import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import type { Role } from "@/generated/prisma/enums";
import { bankDetailsComplete } from "@/lib/bank/labels";
import { rebuildPayoutRequests, reconcileOrderCommission, reopenPayoutRejectedLines, settledKey, type PayoutRole } from "./lines";
import { markPayoutRejectedInWoo } from "@/lib/orders/commission-paid";

const r2 = (n: number) => Math.round(n * 100) / 100;
// A payout that spans months has many lines, each updated in turn: more than
// Prisma's 5 s default can take
const TX_OPTS = { maxWait: 10_000, timeout: 30_000 };

export type DecidedPayout = {
  id: string; amount: number; userId: string; userRole: Role;
  note: string | null; createdAt: Date; snapshotAt: Date | null; periodKey: string | null; periodFromKey: string | null;
  /** Orders whose commission is now paid out (to tell WooCommerce) */
  paidOutOrderIds: string[];
};

/**
 * Pays a payout request: exactly its PENDING lines become PAID. When the
 * admin saw an amount (expectedAmount) and the lines no longer add up to it
 * (a refund or approval landed meanwhile), nothing is paid and the admin is
 * asked to reload. Needs complete bank details and something to pay.
 */
export async function approvePayout(requestId: string, opts: { adminNote?: string; expectedAmount?: number } = {}): Promise<DecidedPayout | null> {
  const result = await prisma.$transaction(async (tx) => {
    const request = await tx.withdrawRequest.findUnique({
      where:  { id: requestId },
      select: { id: true, status: true, userId: true, userRole: true, note: true, createdAt: true, periodKey: true, periodFromKey: true },
    });
    if (!request || request.status !== "PENDING") return null;

    const user = request.userRole === "PHYSICIAN"
      ? await tx.partneringPhysician.findUnique({ where: { id: request.userId }, select: { bankName: true, bankAccountNumber: true, bankAccountName: true, bankAccountType: true, bankOwnershipType: true, routingNumber: true } })
      : await tx.salesRepresentative.findUnique({ where: { id: request.userId }, select: { bankName: true, bankAccountNumber: true, bankAccountName: true, bankAccountType: true, bankOwnershipType: true, routingNumber: true } });
    if (!bankDetailsComplete(user)) throw new Error("User has incomplete bank account details.");

    const lines = await tx.commissionLine.findMany({
      where:  { payoutId: requestId, status: "PENDING" },
      select: { id: true, kind: true, amount: true, orderId: true },
    });
    const amount = r2(lines.reduce((s, l) => s + l.amount, 0));
    if (opts.expectedAmount !== undefined && Math.abs(amount - opts.expectedAmount) > 0.005) {
      throw new Error(`This payout changed to $${amount.toFixed(2)} (a refund or approval came in). Reload the page and check it again.`);
    }
    if (!lines.length || amount <= 0) throw new Error("Nothing to pay: the deductions in this payout are larger than the commission.");
    // Never pay while the person owes money overall (deductions waiting elsewhere)
    const all = await tx.commissionLine.aggregate({ where: { userId: request.userId, userRole: request.userRole, status: "PENDING" }, _sum: { amount: true } });
    const total = r2(all._sum.amount ?? 0);
    if (total < 0) throw new Error(`Nothing can be paid: deductions are larger than the commission waiting, so this person owes $${(-total).toFixed(2)} overall. New commission covers that first.`);

    // Claim it: a second click pays nothing
    const claimed = await tx.withdrawRequest.updateMany({
      where: { id: requestId, status: "PENDING" },
      data: {
        status: "APPROVED", amount, snapshotAt: new Date(), adminNote: opts.adminNote?.trim() || null,
        notificationStatus: "PENDING", notificationAttempts: 0, notificationLastAttemptAt: null, notificationLastError: null,
      },
    });
    if (claimed.count !== 1) return null;

    const now = new Date();
    for (const l of lines) {
      await tx.commissionLine.update({ where: { id: l.id }, data: { status: "PAID", paidAt: now, key: settledKey("paid", l.id) } });
    }

    // The orders' commission is paid out: its WP review is fixed from now on
    const field = request.userRole === "PHYSICIAN" ? "physicianCommissionPaidOutAt" : "salesRepCommissionPaidOutAt";
    const amountField = request.userRole === "PHYSICIAN" ? "physicianCommissionAmount" : "salesRepCommissionAmount";
    const orderIds = [...new Set(lines.filter((l) => l.kind === "ORDER" && l.orderId).map((l) => l.orderId!))];
    const paidOut = orderIds.length
      ? await tx.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, [field]: true, [amountField]: true } })
      : [];
    const first = paidOut.filter((o) => !(o as Record<string, unknown>)[field]);
    if (first.length) await tx.order.updateMany({ where: { id: { in: first.map((o) => o.id) } }, data: { [field]: now } });
    if (orderIds.length) {
      await tx.commissionEvent.createMany({
        data: lines.filter((l) => l.orderId && (l.kind === "ORDER" || l.kind === "DEDUCTION")).map((l) => ({
          key: `paid-out:${l.orderId}:${request.userRole}:${randomUUID()}`, orderId: l.orderId!, userRole: request.userRole,
          action: l.kind === "DEDUCTION" ? "DEDUCTED" : "PAID_OUT", amount: l.amount,
        })),
      });
    }
    return { ...request, amount, snapshotAt: now, paidOutOrderIds: orderIds };
  }, TX_OPTS);
  return result;
}

/**
 * Turns a payout request down: its commission is not paid now (those lines
 * are CANCELLED and stay out of payouts). It can be paid later: Restore on
 * Rejected Payout Requests (restorePayout), or deciding on the commission
 * again on the WooCommerce order. What the user owes is not forgiven:
 * deductions and negative adjustments in it move on to the next payout.
 */
export async function rejectPayout(requestId: string, opts: { adminNote?: string } = {}): Promise<DecidedPayout | null> {
  const result = await prisma.$transaction(async (tx) => {
    const request = await tx.withdrawRequest.findUnique({
      where:  { id: requestId },
      select: { id: true, status: true, userId: true, userRole: true, note: true, createdAt: true, periodKey: true, periodFromKey: true },
    });
    if (!request || request.status !== "PENDING") return null;
    const lines = await tx.commissionLine.findMany({ where: { payoutId: requestId, status: "PENDING" }, select: { id: true, kind: true, amount: true, orderId: true } });
    // Owed money (a deduction, a negative adjustment) is never rejected away
    const owed   = (l: { kind: string; amount: number }) => l.kind === "DEDUCTION" || l.amount < 0;
    const cancel = lines.filter((l) => !owed(l));
    const amount = r2(cancel.reduce((s, l) => s + l.amount, 0));
    const claimed = await tx.withdrawRequest.updateMany({
      where: { id: requestId, status: "PENDING" },
      data:  { status: "REJECTED", amount, snapshotAt: new Date(), adminNote: opts.adminNote?.trim() || null },
    });
    if (claimed.count !== 1) return null;
    const now = new Date();
    for (const l of cancel) {
      await tx.commissionLine.update({
        where: { id: l.id },
        data:  { status: "CANCELLED", cancelledAt: now, key: settledKey("cancelled", l.id), ...(opts.adminNote?.trim() && { note: opts.adminNote.trim() }) },
      });
    }
    // Deductions and negative adjustments wait for the next payout
    const carry = lines.filter(owed).map((l) => l.id);
    if (carry.length) await tx.commissionLine.updateMany({ where: { id: { in: carry } }, data: { payoutId: null } });
    const orderIds = [...new Set(cancel.map((l) => l.orderId).filter((x): x is string => !!x))];
    return { ...request, amount, snapshotAt: now, paidOutOrderIds: [], rejectedOrderIds: orderIds };
  }, TX_OPTS);
  if (!result) return null;
  await rebuildPayoutRequests(result.userId, result.userRole as PayoutRole);
  // The WooCommerce order shows "payout rejected – not paid" for it
  await markPayoutRejectedInWoo(result.rejectedOrderIds);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { rejectedOrderIds: _o, ...decided } = result;
  return decided;
}

/**
 * Restore on Rejected Payout Requests: the commission of a rejected payout
 * becomes payable again and goes into the user's next payout. Order
 * commission is worked out afresh from the order's current review (so one
 * rejected on the WooCommerce order since stays at $0); other lines (positive
 * adjustments) go back as they were. Returns the amount put back, or null
 * when the request is not a rejected one (or already restored).
 */
export async function restorePayout(requestId: string): Promise<{ userId: string; userRole: Role; amount: number } | null> {
  const request = await prisma.withdrawRequest.findUnique({
    where:  { id: requestId },
    select: { id: true, status: true, userId: true, userRole: true, restoredAt: true },
  });
  if (!request || request.status !== "REJECTED" || request.restoredAt) return null;
  // Claim it: a second click restores nothing
  const claimed = await prisma.withdrawRequest.updateMany({
    where: { id: requestId, status: "REJECTED", OR: [{ restoredAt: null }, { restoredAt: { isSet: false } }] },
    data:  { restoredAt: new Date() },
  });
  if (claimed.count !== 1) return null;

  const role = request.userRole as PayoutRole;
  const before = await pendingTotal(request.userId, role);
  const lines = await prisma.commissionLine.findMany({
    where:  { payoutId: requestId, status: "CANCELLED" },
    select: { id: true, kind: true, orderId: true },
  });
  // Lines not tied to an order's commission (adjustments): back to pending
  const other = lines.filter((l) => !(l.kind === "ORDER" && l.orderId)).map((l) => l.id);
  if (other.length) {
    await prisma.commissionLine.updateMany({
      where: { id: { in: other }, status: "CANCELLED" },
      data:  { status: "PENDING", payoutId: null, cancelledAt: null },
    });
  }
  // Orders: worked out again from their current review
  const orderIds = [...new Set(lines.filter((l) => l.kind === "ORDER" && l.orderId).map((l) => l.orderId!))];
  for (const orderId of orderIds) {
    await reopenPayoutRejectedLines(orderId, role);
    await reconcileOrderCommission(orderId);
  }
  await rebuildPayoutRequests(request.userId, role);
  await markPayoutRejectedInWoo(orderIds);
  return { userId: request.userId, userRole: request.userRole, amount: r2((await pendingTotal(request.userId, role)) - before) };
}

async function pendingTotal(userId: string, userRole: PayoutRole): Promise<number> {
  const agg = await prisma.commissionLine.aggregate({ where: { userId, userRole, status: "PENDING" }, _sum: { amount: true } });
  return r2(agg._sum.amount ?? 0);
}
