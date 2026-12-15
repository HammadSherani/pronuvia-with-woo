import { requireAdmin }     from "@/lib/auth/dal";
import { isApproved } from "@/lib/orders/commission-review";
import { markAdminNavSeen } from "@/lib/admin/nav-badges";
import { prisma }           from "@/lib/db/prisma";
import { PageHeader }       from "@/components/admin/page-header";
import { CommissionPayoutClient } from "@/components/admin/commission-payout-client";
import { getCurrentPeriod } from "@/lib/withdrawals/monthly";
import { wpAdmin } from "@/lib/woo/admin-links";
import { payoutsLocked, payoutTestAccounts } from "@/lib/withdrawals/lock";
import { countUsersToNotify } from "@/actions/admin/notify-bank";
import { periodLabel, periodKeyOf } from "@/lib/commission/lines";
import type { NeedsReviewEntry } from "@/components/admin/needs-review-section";

export const metadata = { title: "Commission Payout – Pronuvia Admin" };

export default async function CommissionPayoutPage() {
  const session = await requireAdmin();
  await markAdminNavSeen(session.userId, "payouts");

  // ── Current (still-open) commission period bounds ──────────────────────────
  // Same PAYOUT_TIMEZONE-aware boundary the monthly sweep/cron use, so this
  // preview always matches exactly what will be swept once the period closes.
  const currentPeriod = getCurrentPeriod(new Date(), process.env.PAYOUT_TIMEZONE ?? "UTC");
  const monthStart    = currentPeriod.start;
  const monthEnd      = currentPeriod.end;
  const monthLabel    = currentPeriod.label;

  // ── Fetch everything in parallel ──────────────────────────────────────────
  const [
    pendingWithdrawals,
    rejectedWithdrawals,
    currentMonthRepOrders,
    currentMonthDocOrders,
    currentMonthRefunds,
  ] = await Promise.all([
    // PENDING payout requests: one per user and commission month, oldest month first
    prisma.withdrawRequest.findMany({
      where:   { status: "PENDING" },
      orderBy: [{ periodKey: "asc" }, { createdAt: "desc" }],
      select:  { id: true, userId: true, userRole: true, amount: true, note: true, createdAt: true, periodKey: true, periodFromKey: true },
    }),
    // REJECTED payout requests
    prisma.withdrawRequest.findMany({
      where:   { status: "REJECTED" },
      orderBy: { createdAt: "desc" },
      select:  { id: true, userId: true, userRole: true, amount: true, note: true, adminNote: true, createdAt: true, snapshotAt: true, periodKey: true, periodFromKey: true, restoredAt: true },
    }),
    // Sales rep commissions awaiting the admin's review (WP order page), any month
    prisma.order.findMany({
      where: {
        salesRepId:               { not: null },
        salesRepCommissionAmount: { gt: 0 },
        salesRepCommissionReview: "AWAITING",
        status:                   { notIn: ["CANCELLED", "REFUNDED"] },
        commissionPaid:           false,
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, wooOrderId: true,
        salesRepId: true, orderNumber: true, createdAt: true, status: true, returnedAt: true, returnReason: true,
        salesRepCommissionAmount: true, salesRepClawback: true, salesRepCommissionRate: true,
      },
    }),
    // Current month orders for physicians with commission not yet credited to their wallet
    prisma.order.findMany({
      where: {
        physicianId:               { not: null },
        physicianCommissionAmount: { gt: 0 },
        physicianCommissionReview: "AWAITING",
        status:                    { notIn: ["CANCELLED", "REFUNDED"] },
        commissionPaid:            false,
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, wooOrderId: true,
        physicianId: true, orderNumber: true, createdAt: true, status: true, returnedAt: true, returnReason: true,
        physicianCommissionAmount: true, physicianClawback: true, physicianCommissionRate: true,
      },
      }),
    // Refunds processed this month, including refunds for older orders.
    prisma.orderRefund.findMany({
      where: {
        processedAt: { gte: monthStart, lt: monthEnd },
        OR: [
          { salesRepClawback: { gt: 0 } },
          { physicianClawback: { gt: 0 } },
        ],
      },
      select: {
        orderId: true, processedAt: true, reason: true,
        salesRepClawback: true, physicianClawback: true,
      },
    }),
  ]);

  const refundTotals = new Map<string, {
    salesRep: number;
    physician: number;
    processedAt: Date;
    reason: string | null;
  }>();
  for (const refund of currentMonthRefunds) {
    const existing = refundTotals.get(refund.orderId);
    if (existing) {
      existing.salesRep = parseFloat((existing.salesRep + refund.salesRepClawback).toFixed(2));
      existing.physician = parseFloat((existing.physician + refund.physicianClawback).toFixed(2));
      if (refund.processedAt > existing.processedAt) {
        existing.processedAt = refund.processedAt;
        existing.reason = refund.reason;
      }
    } else {
      refundTotals.set(refund.orderId, {
        salesRep: refund.salesRepClawback,
        physician: refund.physicianClawback,
        processedAt: refund.processedAt,
        reason: refund.reason,
      });
    }
  }

  const refundedOrderIds = [...refundTotals.keys()];
  const refundedOrders = refundedOrderIds.length
    ? await prisma.order.findMany({
        where: { id: { in: refundedOrderIds } },
        select: {
          id: true, orderNumber: true, createdAt: true, status: true, returnedAt: true, returnReason: true,
          salesRepId: true, salesRepCommissionAmount: true, salesRepClawback: true, salesRepCommissionRate: true,
          physicianId: true, physicianCommissionAmount: true, physicianClawback: true, physicianCommissionRate: true,
        },
      })
    : [];

  // ── Collect all user IDs ──────────────────────────────────────────────────
  const withdrawRepIds = [...new Set([
    ...pendingWithdrawals.filter((r) => r.userRole === "SALES_REP").map((r) => r.userId),
    ...rejectedWithdrawals.filter((r) => r.userRole === "SALES_REP").map((r) => r.userId),
  ])];
  const withdrawDocIds = [...new Set([
    ...pendingWithdrawals.filter((r) => r.userRole === "PHYSICIAN").map((r) => r.userId),
    ...rejectedWithdrawals.filter((r) => r.userRole === "PHYSICIAN").map((r) => r.userId),
  ])];

  const currentRepIds = [...new Set(currentMonthRepOrders.map((o) => o.salesRepId!))];
  const currentDocIds = [...new Set(currentMonthDocOrders.map((o) => o.physicianId!))];
  const refundedRepIds = [...new Set(refundedOrders.filter((o) => o.salesRepId && o.salesRepCommissionAmount > 0).map((o) => o.salesRepId!))];
  const refundedDocIds = [...new Set(refundedOrders.filter((o) => o.physicianId && o.physicianCommissionAmount > 0).map((o) => o.physicianId!))];

  const allRepIds = [...new Set([...withdrawRepIds, ...currentRepIds, ...refundedRepIds])];
  const allDocIds = [...new Set([...withdrawDocIds, ...currentDocIds, ...refundedDocIds])];

  // ── Fetch user info + commission-paid orders for payout modals ─────────────
  const [reps, physicians, repCommOrders, docCommOrders] = await Promise.all([
    allRepIds.length
      ? prisma.salesRepresentative.findMany({
          where:  { id: { in: allRepIds } },
          select: { id: true, firstName: true, lastName: true, email: true, bankName: true, bankAccountNumber: true, bankAccountName: true, bankAccountType: true, bankOwnershipType: true, routingNumber: true, bankNotifyRequested: true },
        })
      : [],
    allDocIds.length
      ? prisma.partneringPhysician.findMany({
          where:  { id: { in: allDocIds } },
          select: { id: true, firstName: true, lastName: true, email: true, bankName: true, bankAccountNumber: true, bankAccountName: true, bankAccountType: true, bankOwnershipType: true, routingNumber: true, bankNotifyRequested: true },
        })
      : [],
    // A payout's orders are its commission lines (shown on its detail page)
    [] as { salesRepId: string | null; orderNumber: string; createdAt: Date; salesRepCommissionAmount: number; salesRepCommissionRate: number }[],
    [] as { physicianId: string | null; orderNumber: string; createdAt: Date; physicianCommissionAmount: number; physicianCommissionRate: number }[],
  ]);

  const repMap = new Map(reps.map((r) => [r.id, r]));
  const docMap = new Map(physicians.map((p) => [p.id, p]));

  // ── Build commission-paid order maps for payout modal ────────────────────
  type OrderRow = { orderNumber: string; createdAt: string; amount: number; rate: number };
  const repOrderMap = new Map<string, OrderRow[]>();
  const docOrderMap = new Map<string, OrderRow[]>();

  for (const o of repCommOrders) {
    const id = o.salesRepId!;
    const arr = repOrderMap.get(id) ?? [];
    arr.push({ orderNumber: o.orderNumber, createdAt: o.createdAt.toISOString(), amount: o.salesRepCommissionAmount ?? 0, rate: o.salesRepCommissionRate ?? 0 });
    repOrderMap.set(id, arr);
  }
  for (const o of docCommOrders) {
    const id = o.physicianId!;
    const arr = docOrderMap.get(id) ?? [];
    arr.push({ orderNumber: o.orderNumber, createdAt: o.createdAt.toISOString(), amount: o.physicianCommissionAmount ?? 0, rate: o.physicianCommissionRate ?? 0 });
    docOrderMap.set(id, arr);
  }

  // ── Build PENDING PAYOUT rows (previous months) ───────────────────────────
  type UserInfo = { firstName: string; lastName: string; email: string; bankName: string | null; bankAccountNumber: string | null; bankAccountName: string | null; bankAccountType: string | null; bankOwnershipType: string | null; routingNumber: string | null; bankNotifyRequested: boolean };

  // Deductions in each pending payout (shown with the amount and in the Approve dialog)
  const deductionLines = pendingWithdrawals.length ? await prisma.commissionLine.findMany({
    where:  { payoutId: { in: pendingWithdrawals.map((r) => r.id) }, status: "PENDING", kind: "DEDUCTION" },
    select: { payoutId: true, orderNumber: true, amount: true },
  }) : [];
  const deductionsOf = new Map<string, { orderNumber: string | null; amount: number }[]>();
  for (const l of deductionLines) deductionsOf.set(l.payoutId!, [...(deductionsOf.get(l.payoutId!) ?? []), { orderNumber: l.orderNumber, amount: l.amount }]);

  const pending = pendingWithdrawals.flatMap((r) => {
    const user = r.userRole === "PHYSICIAN" ? docMap.get(r.userId) : repMap.get(r.userId);
    if (!user) return [];
    const orders = r.userRole === "PHYSICIAN" ? (docOrderMap.get(r.userId) ?? []) : (repOrderMap.get(r.userId) ?? []);
    return [{
      id: r.id, userId: r.userId, userRole: r.userRole as "PHYSICIAN" | "SALES_REP",
      amount: r.amount, note: r.note, createdAt: r.createdAt.toISOString(), periodKey: r.periodKey, periodFromKey: r.periodFromKey,
      deductions: deductionsOf.get(r.id) ?? [],
      user: user as UserInfo, orders,
    }];
  });

  // Rejected payouts that still hold commission (not paid): Restore puts it back
  const restorable = new Set(rejectedWithdrawals.length
    ? (await prisma.commissionLine.groupBy({
        by:    ["payoutId"],
        where: { payoutId: { in: rejectedWithdrawals.map((r) => r.id) }, status: "CANCELLED", amount: { gt: 0 } },
      })).map((g) => g.payoutId)
    : []);
  // What Restore would put back now (lib/commission/payout.ts restorePayout): the
  // payout's lines still there, order commission only while it is still payable.
  // Not the amount saved when it was rejected: lines can be deleted since.
  const cancelledLines = rejectedWithdrawals.length
    ? await prisma.commissionLine.findMany({
        where:  { payoutId: { in: rejectedWithdrawals.map((r) => r.id) }, status: "CANCELLED" },
        select: { payoutId: true, kind: true, orderId: true, amount: true, userRole: true },
      })
    : [];
  const lineOrders = new Map((await prisma.order.findMany({
    where:  { id: { in: [...new Set(cancelledLines.map((l) => l.orderId).filter((x): x is string => !!x))] } },
    select: { id: true, status: true, physicianCommissionReview: true, salesRepCommissionReview: true },
  })).map((o) => [o.id, o]));
  const restoreAmount = new Map<string, number>();
  for (const l of cancelledLines) {
    if (l.kind === "ORDER" && l.orderId) {
      const o = lineOrders.get(l.orderId);
      const review = l.userRole === "PHYSICIAN" ? o?.physicianCommissionReview : o?.salesRepCommissionReview;
      if (!o || o.status === "REFUNDED" || o.status === "CANCELLED" || !isApproved(review)) continue;
    }
    restoreAmount.set(l.payoutId!, Math.round(((restoreAmount.get(l.payoutId!) ?? 0) + l.amount) * 100) / 100);
  }
  const rejected = rejectedWithdrawals.flatMap((r) => {
    const user = r.userRole === "PHYSICIAN" ? docMap.get(r.userId) : repMap.get(r.userId);
    if (!user) return [];
    return [{
      id: r.id, userId: r.userId, userRole: r.userRole as "PHYSICIAN" | "SALES_REP",
      amount: r.amount, note: r.note, adminNote: r.adminNote, createdAt: r.createdAt.toISOString(), periodKey: r.periodKey, periodFromKey: r.periodFromKey,
      restoredAt: r.restoredAt?.toISOString() ?? null, restorable: !r.restoredAt && restorable.has(r.id),
      // Set when it was rejected; older rows fall back to the request date
      rejectedAt: (r.snapshotAt ?? r.createdAt).toISOString(), restoreAmount: restoreAmount.get(r.id) ?? 0,
      user: user as UserInfo,
    }];
  });

  // ── Build CURRENT MONTH commission rows ───────────────────────────────────
  type CurrentMonthOrder = { orderNumber: string; createdAt: string; amount: number; rate: number; reviewHref?: string };
  type RejectedCommissionOrder = {
    orderNumber: string;
    createdAt: string;
    amount: number;
    rate: number;
    refundedAt: string;
    reason: string | null;
  };
  type CurrentMonthEntry = {
    userId:          string;
    userRole:        "PHYSICIAN" | "SALES_REP";
    userName:        string;
    userEmail:       string;
    orderCount:      number;
    totalCommission: number;
    orders:          CurrentMonthOrder[];
  };
  type RejectedCommissionEntry = {
    userId:              string;
    userRole:            "PHYSICIAN" | "SALES_REP";
    userName:            string;
    userEmail:           string;
    orderCount:          number;
    totalRejectedCommission: number;
    orders:              RejectedCommissionOrder[];
  };

  // Group rep orders by userId
  const repCurrentMap = new Map<string, CurrentMonthOrder[]>();
  for (const o of currentMonthRepOrders) {
    if (o.status === "CANCELLED") continue;
    const id = o.salesRepId!;
    const refundTotal = refundTotals.get(o.id)?.salesRep ?? 0;
    const clawback = Math.max(o.salesRepClawback ?? 0, refundTotal);
    const netCommission = Math.max(0, (o.salesRepCommissionAmount ?? 0) - clawback);
    if (netCommission <= 0) continue;
    const arr = repCurrentMap.get(id) ?? [];
    arr.push({ orderNumber: o.orderNumber, createdAt: o.createdAt.toISOString(), amount: netCommission, rate: o.salesRepCommissionRate ?? 0, reviewHref: o.wooOrderId ? wpAdmin.editOrder(o.wooOrderId) : undefined });
    repCurrentMap.set(id, arr);
  }
  // Group doc orders by userId
  const docCurrentMap = new Map<string, CurrentMonthOrder[]>();
  for (const o of currentMonthDocOrders) {
    if (o.status === "CANCELLED") continue;
    const id = o.physicianId!;
    const refundTotal = refundTotals.get(o.id)?.physician ?? 0;
    const clawback = Math.max(o.physicianClawback ?? 0, refundTotal);
    const netCommission = Math.max(0, (o.physicianCommissionAmount ?? 0) - clawback);
    if (netCommission <= 0) continue;
    const arr = docCurrentMap.get(id) ?? [];
    arr.push({ orderNumber: o.orderNumber, createdAt: o.createdAt.toISOString(), amount: netCommission, rate: o.physicianCommissionRate ?? 0, reviewHref: o.wooOrderId ? wpAdmin.editOrder(o.wooOrderId) : undefined });
    docCurrentMap.set(id, arr);
  }

  const currentMonth: CurrentMonthEntry[] = [
    ...[...repCurrentMap.entries()].map(([id, orders]) => {
      const user = repMap.get(id);
      return {
        userId:          id,
        userRole:        "SALES_REP" as const,
        userName:        user ? `${user.firstName} ${user.lastName}` : "Unknown",
        userEmail:       user?.email ?? "",
        orderCount:      orders.length,
        totalCommission: parseFloat(orders.reduce((s, o) => s + o.amount, 0).toFixed(2)),
        orders,
      };
    }),
    ...[...docCurrentMap.entries()].map(([id, orders]) => {
      const user = docMap.get(id);
      return {
        userId:          id,
        userRole:        "PHYSICIAN" as const,
        userName:        user ? `${user.firstName} ${user.lastName}` : "Unknown",
        userEmail:       user?.email ?? "",
        orderCount:      orders.length,
        totalCommission: parseFloat(orders.reduce((s, o) => s + o.amount, 0).toFixed(2)),
        orders,
      };
    }),
  ].sort((a, b) => b.totalCommission - a.totalCommission);

  // Group commission clawbacks from refunds processed during this month.
  const repRejectedMap = new Map<string, RejectedCommissionOrder[]>();
  const docRejectedMap = new Map<string, RejectedCommissionOrder[]>();
  const seenRejectedRepOrders = new Set<string>();
  const seenRejectedDocOrders = new Set<string>();

  for (const o of [...currentMonthRepOrders, ...refundedOrders]) {
    const refund = refundTotals.get(o.id);
    const amount = refund?.salesRep ?? 0;
    if (!o.salesRepId || amount <= 0 || seenRejectedRepOrders.has(o.id)) continue;
    seenRejectedRepOrders.add(o.id);
    const arr = repRejectedMap.get(o.salesRepId) ?? [];
    arr.push({
      orderNumber: o.orderNumber,
      createdAt: o.createdAt.toISOString(),
      amount,
      rate: o.salesRepCommissionRate ?? 0,
      refundedAt: (refund?.processedAt ?? o.returnedAt ?? o.createdAt).toISOString(),
      reason: refund?.reason ?? o.returnReason,
    });
    repRejectedMap.set(o.salesRepId, arr);
  }
  for (const o of [...currentMonthDocOrders, ...refundedOrders]) {
    const refund = refundTotals.get(o.id);
    const amount = refund?.physician ?? 0;
    if (!o.physicianId || amount <= 0 || seenRejectedDocOrders.has(o.id)) continue;
    seenRejectedDocOrders.add(o.id);
    const arr = docRejectedMap.get(o.physicianId) ?? [];
    arr.push({
      orderNumber: o.orderNumber,
      createdAt: o.createdAt.toISOString(),
      amount,
      rate: o.physicianCommissionRate ?? 0,
      refundedAt: (refund?.processedAt ?? o.returnedAt ?? o.createdAt).toISOString(),
      reason: refund?.reason ?? o.returnReason,
    });
    docRejectedMap.set(o.physicianId, arr);
  }

  // Commissions the admin rejected on the WP order page, for orders this month
  const adminRejected = await prisma.order.findMany({
    where: {
      createdAt: { gte: monthStart, lt: monthEnd },
      OR: [{ salesRepCommissionReview: "REJECTED" }, { physicianCommissionReview: "REJECTED" }],
    },
    select: {
      id: true, orderNumber: true, createdAt: true, commissionReviewNotes: true,
      salesRepId: true, salesRepCommissionAmount: true, salesRepCommissionRate: true, salesRepCommissionReview: true,
      physicianId: true, physicianCommissionAmount: true, physicianCommissionRate: true, physicianCommissionReview: true,
    },
  });
  for (const o of adminRejected) {
    const notes = (o.commissionReviewNotes ?? {}) as Record<string, { note?: string | null; at?: string | null; by?: string | null }>;
    for (const [userId, review, amount, rate, key, map, seen] of [
      [o.salesRepId, o.salesRepCommissionReview, o.salesRepCommissionAmount, o.salesRepCommissionRate, "salesRep", repRejectedMap, seenRejectedRepOrders],
      [o.physicianId, o.physicianCommissionReview, o.physicianCommissionAmount, o.physicianCommissionRate, "physician", docRejectedMap, seenRejectedDocOrders],
    ] as const) {
      if (!userId || review !== "REJECTED" || amount <= 0 || seen.has(o.id)) continue;
      seen.add(o.id);
      const arr = map.get(userId) ?? [];
      arr.push({
        orderNumber: o.orderNumber,
        createdAt:   o.createdAt.toISOString(),
        amount,
        rate:        rate ?? 0,
        refundedAt:  (notes[key]?.at ? new Date(notes[key].at!) : o.createdAt).toISOString(),
        // Pronuvia itself rejects it when the order is cancelled
        reason:      notes[key]?.by === "Pronuvia" ? (notes[key]?.note ?? "Rejected") : `Rejected by admin${notes[key]?.note ? `: ${notes[key].note}` : ""}`,
      });
      map.set(userId, arr);
    }
  }
  // Commission the admin refunded on the WP order page this month, after it was paid
  const commissionRefunds = await prisma.commissionRefund.findMany({ where: { createdAt: { gte: monthStart, lt: monthEnd } } });
  if (commissionRefunds.length) {
    const refundOrders = new Map((await prisma.order.findMany({
      where:  { id: { in: [...new Set(commissionRefunds.map((c) => c.orderId))] } },
      select: { id: true, orderNumber: true, createdAt: true, salesRepCommissionRate: true, physicianCommissionRate: true },
    })).map((o) => [o.id, o]));
    for (const c of commissionRefunds) {
      const o = refundOrders.get(c.orderId);
      if (!o) continue;
      const map = c.userRole === "PHYSICIAN" ? docRejectedMap : repRejectedMap;
      const arr = map.get(c.userId) ?? [];
      arr.push({
        orderNumber: o.orderNumber,
        createdAt:   o.createdAt.toISOString(),
        amount:      c.amount,
        rate:        (c.userRole === "PHYSICIAN" ? o.physicianCommissionRate : o.salesRepCommissionRate) ?? 0,
        refundedAt:  c.createdAt.toISOString(),
        reason:      `Commission refunded by admin${c.note ? `: ${c.note}` : ""}`,
      });
      map.set(c.userId, arr);
    }
  }

  // Names of users seen only here
  const missingReps = [...repRejectedMap.keys()].filter((id) => !repMap.has(id));
  const missingDocs = [...docRejectedMap.keys()].filter((id) => !docMap.has(id));
  if (missingReps.length) {
    for (const r of await prisma.salesRepresentative.findMany({ where: { id: { in: missingReps } }, select: { id: true, firstName: true, lastName: true, email: true, bankName: true, bankAccountNumber: true, bankAccountName: true, bankAccountType: true, bankOwnershipType: true, routingNumber: true, bankNotifyRequested: true } })) repMap.set(r.id, r);
  }
  if (missingDocs.length) {
    for (const d of await prisma.partneringPhysician.findMany({ where: { id: { in: missingDocs } }, select: { id: true, firstName: true, lastName: true, email: true, bankName: true, bankAccountNumber: true, bankAccountName: true, bankAccountType: true, bankOwnershipType: true, routingNumber: true, bankNotifyRequested: true } })) docMap.set(d.id, d);
  }

  const rejectedCommission: RejectedCommissionEntry[] = [
    ...[...repRejectedMap.entries()].map(([id, orders]) => {
      const user = repMap.get(id);
      return {
        userId: id,
        userRole: "SALES_REP" as const,
        userName: user ? `${user.firstName} ${user.lastName}` : "Unknown",
        userEmail: user?.email ?? "",
        orderCount: orders.length,
        totalRejectedCommission: parseFloat(orders.reduce((s, o) => s + o.amount, 0).toFixed(2)),
        orders,
      };
    }),
    ...[...docRejectedMap.entries()].map(([id, orders]) => {
      const user = docMap.get(id);
      return {
        userId: id,
        userRole: "PHYSICIAN" as const,
        userName: user ? `${user.firstName} ${user.lastName}` : "Unknown",
        userEmail: user?.email ?? "",
        orderCount: orders.length,
        totalRejectedCommission: parseFloat(orders.reduce((s, o) => s + o.amount, 0).toFixed(2)),
        orders,
      };
    }),
  ].sort((a, b) => b.totalRejectedCommission - a.totalRejectedCommission);

  // ── Needs review: old-site commission up to 12/31/2025 ────────────────────
  const reviewLines = await prisma.commissionLine.findMany({
    where:   { status: "NEEDS_REVIEW" },
    select:  { id: true, userId: true, userRole: true, orderNumber: true, amount: true, note: true, periodKey: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const reviewRepIds = [...new Set(reviewLines.filter((l) => l.userRole === "SALES_REP" && !repMap.has(l.userId)).map((l) => l.userId))];
  const reviewDocIds = [...new Set(reviewLines.filter((l) => l.userRole === "PHYSICIAN" && !docMap.has(l.userId)).map((l) => l.userId))];
  const bankFields = { id: true, firstName: true, lastName: true, email: true, bankName: true, bankAccountNumber: true, bankAccountName: true, bankAccountType: true, bankOwnershipType: true, routingNumber: true, bankNotifyRequested: true } as const;
  if (reviewRepIds.length) for (const r of await prisma.salesRepresentative.findMany({ where: { id: { in: reviewRepIds } }, select: bankFields })) repMap.set(r.id, r);
  if (reviewDocIds.length) for (const d of await prisma.partneringPhysician.findMany({ where: { id: { in: reviewDocIds } }, select: bankFields })) docMap.set(d.id, d);
  const reviewByUser = new Map<string, NeedsReviewEntry>();
  for (const l of reviewLines) {
    const role = l.userRole as "PHYSICIAN" | "SALES_REP";
    const user = role === "PHYSICIAN" ? docMap.get(l.userId) : repMap.get(l.userId);
    const k = `${l.userId}:${role}`;
    const e = reviewByUser.get(k) ?? { userId: l.userId, userRole: role, userName: user ? `${user.firstName} ${user.lastName}` : "Unknown", userEmail: user?.email ?? "", total: 0, lines: [] };
    e.lines.push({ id: l.id, orderNumber: l.orderNumber, date: l.createdAt.toISOString(), periodLabel: periodLabel(l.periodKey), amount: l.amount, note: l.note });
    e.total = Math.round((e.total + l.amount) * 100) / 100;
    reviewByUser.set(k, e);
  }
  const needsReview = [...reviewByUser.values()].sort((a, b) => b.total - a.total);

  return (
    <div>
      <PageHeader
        title="Commission Payout"
        description="Pay commission month by month: each payout is one person's approved commission for one month"
      />
      <CommissionPayoutClient
        pending={pending}
        rejected={rejected}
        currentMonth={currentMonth}
        rejectedCommission={rejectedCommission}
        monthLabel={monthLabel}
        locked={payoutsLocked()}
        testAccounts={payoutTestAccounts()}
        notifyAllCount={await countUsersToNotify()}
        needsReview={needsReview}
        openPeriodKey={periodKeyOf(new Date())}
      />
    </div>
  );
}
