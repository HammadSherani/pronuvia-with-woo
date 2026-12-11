import "server-only";
import { prisma } from "@/lib/db/prisma";
import { commissionNet } from "@/lib/orders/commission-review";
import { periodLabel, type PayoutRole } from "./lines";

// What one person's commission on each order really is, for the admin's
// doctor / rep Summary pages: worth (0 when rejected, refunded or cancelled)
// and where it stands — awaiting approval, to be paid (in which month's
// payout), paid — from the commission lines, not from the old commissionPaid
// flag (which only means "approved and in Commission Payout").

export type CommissionTone = "paid" | "pending" | "awaiting" | "review" | "rejected" | "none";
export type OrderCommission = { amount: number; label: string; tone: CommissionTone };

type OrderIn = {
  id: string; status: string;
  review: string | null; amount: number; clawback: number | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function orderCommissions(userId: string, role: PayoutRole, orders: OrderIn[]): Promise<Map<string, OrderCommission>> {
  const lines = orders.length
    ? await prisma.commissionLine.findMany({
        where:  { userId, userRole: role, orderId: { in: orders.map((o) => o.id) } },
        select: { orderId: true, status: true, amount: true, periodKey: true, payoutId: true },
      })
    : [];
  const byOrder = new Map<string, typeof lines>();
  for (const l of lines) byOrder.set(l.orderId!, [...(byOrder.get(l.orderId!) ?? []), l]);

  const out = new Map<string, OrderCommission>();
  for (const o of orders) {
    const ls = byOrder.get(o.id) ?? [];
    const sum = (s: string) => r2(ls.filter((l) => l.status === s).reduce((t, l) => t + l.amount, 0));
    const paid = sum("PAID"), pending = sum("PENDING"), review = sum("NEEDS_REVIEW"), cancelled = sum("CANCELLED");
    const gone = o.status === "REFUNDED" || o.status === "CANCELLED";
    const net = gone || o.review === "REJECTED" ? 0 : commissionNet(o.review as never, o.amount, o.clawback);
    const month = ls.find((l) => l.status === "PENDING")?.periodKey;

    let c: OrderCommission;
    if (o.amount <= 0)                c = { amount: 0, label: "—", tone: "none" };
    else if (o.review === "REJECTED") c = { amount: 0, label: "Rejected", tone: "rejected" };
    else if (gone)                    c = paid > 0
                                        ? { amount: r2(paid + pending), label: pending < 0 ? "Paid, taken back from the next payout" : "Paid", tone: "paid" }
                                        : { amount: 0, label: o.status === "REFUNDED" ? "Refunded" : "Cancelled", tone: "rejected" };
    // Not approved yet, so not in `net` (wallet money): what it will be once approved
    else if (o.review === "AWAITING") c = { amount: r2(Math.max(0, o.amount - (o.clawback ?? 0))), label: "Awaiting approval", tone: "awaiting" };
    else if (review > 0)              c = { amount: net, label: "Old balance, under review", tone: "review" };
    else if (pending > 0 && paid > 0) c = { amount: net, label: `Part paid · rest in ${periodLabel(month)}`, tone: "pending" };
    else if (pending > 0)             c = { amount: net, label: `To be paid · ${periodLabel(month)}`, tone: "pending" };
    else if (paid > 0)                c = { amount: net, label: "Paid", tone: "paid" };
    // Its payout was rejected: not paid (Restore, or a new decision on the order, reopens it)
    else if (cancelled > 0)           c = { amount: net, label: "Payout rejected · not paid", tone: "rejected" };
    else                              c = { amount: net, label: "Approved", tone: "pending" };
    out.set(o.id, c);
  }
  return out;
}

/** Totals for the Summary cards: revenue without refunded / cancelled orders; paid and to be paid from the lines. */
export async function commissionTotals(userId: string, role: PayoutRole, orders: (OrderIn & { total: number; returnedTotal: number | null })[], states: Map<string, OrderCommission>) {
  const revenue = r2(orders.reduce((s, o) => s + (o.status === "REFUNDED" || o.status === "CANCELLED" ? 0 : o.total - (o.returnedTotal ?? 0)), 0));
  const commission = r2(orders.reduce((s, o) => {
    const c = states.get(o.id);
    return s + (c && c.tone !== "rejected" && c.tone !== "none" ? c.amount : 0);
  }, 0));
  const sums = await prisma.commissionLine.groupBy({ by: ["status"], where: { userId, userRole: role }, _sum: { amount: true } });
  const of = (s: string) => r2(sums.find((x) => x.status === s)?._sum.amount ?? 0);
  return { revenue, commission, paid: of("PAID"), toBePaid: of("PENDING") };
}

export const TONE_CLASS: Record<CommissionTone, string> = {
  paid:     "text-emerald-700 bg-emerald-50 border-emerald-200",
  pending:  "text-blue-700 bg-blue-50 border-blue-200",
  awaiting: "text-amber-700 bg-amber-50 border-amber-200",
  review:   "text-amber-700 bg-amber-50 border-amber-200",
  rejected: "text-gray-500 bg-gray-50 border-gray-200",
  none:     "text-gray-400 bg-gray-50 border-gray-200",
};
