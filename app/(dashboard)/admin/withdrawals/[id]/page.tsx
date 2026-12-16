import { notFound }  from "next/navigation";
import Link           from "next/link";
import { requireAdmin } from "@/lib/auth/dal";
import { prisma }      from "@/lib/db/prisma";
import { WithdrawalDetailActions } from "@/components/admin/withdrawal-detail-actions";
import { payoutsLockedFor } from "@/lib/withdrawals/lock";
import { OrderStatus } from "@/generated/prisma/enums";
import { formatDate, formatMonthYear } from "@/lib/utils/timezone";
import { getPayoutStatementOrders, statementCounts } from "@/lib/withdrawals/statement";
import { periodKeyOf } from "@/lib/commission/lines";
import { payoutPeriodLabel, deductionBreakdown } from "@/lib/commission/period-label";
import { adminOrderHref } from "@/lib/woo/admin-links";
import { bankDetailsComplete, bankDetailsPartial } from "@/lib/bank/labels";

export const metadata = { title: "Withdrawal Orders – Pronuvia Admin" };

type Props = { params: Promise<{ id: string }> };

function fmt(n: number) {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function parsePeriod(note: string | null, createdAt: Date): string {
  if (note) {
    const m = note.match(/Auto withdrawal\s*[–-]\s*(.+)/i);
    if (m) return m[1].trim();
  }
  return formatMonthYear(createdAt);
}

function extractProducts(items: unknown[]): string {
  if (!Array.isArray(items) || items.length === 0) return "—";
  return items
    .map((item) => {
      if (typeof item === "object" && item !== null) {
        const i = item as Record<string, unknown>;
        const title = i.title ?? i.name ?? i.productTitle ?? "";
        const qty   = i.quantity ?? i.qty ?? 1;
        return qty && Number(qty) > 1 ? `${title} ×${qty}` : String(title);
      }
      return "";
    })
    .filter(Boolean)
    .join(", ");
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  PENDING:    { label: "Pending",    cls: "bg-amber-50 text-amber-700 border-amber-200" },
  PROCESSING: { label: "Processing", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  SHIPPED:    { label: "Shipped",    cls: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  DELIVERED:  { label: "Delivered",  cls: "bg-teal-50 text-teal-700 border-teal-200" },
  COMPLETED:  { label: "Completed",  cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  CANCELLED:  { label: "Cancelled",  cls: "bg-gray-50 text-gray-500 border-gray-200" },
  REFUNDED:   { label: "Refunded",   cls: "bg-red-50 text-red-600 border-red-200" },
};

export default async function WithdrawalOrdersPage({ params }: Props) {
  await requireAdmin();
  const { id } = await params;

  const request = await prisma.withdrawRequest.findUnique({ where: { id } });
  if (!request) notFound();

  const isRep = request.userRole === "SALES_REP";

  const [rep, physician] = await Promise.all([
    isRep
      ? prisma.salesRepresentative.findUnique({
          where:  { id: request.userId },
          select: { id: true, firstName: true, lastName: true, email: true, bankName: true, bankAccountName: true, bankAccountNumber: true, routingNumber: true, bankAccountType: true, bankOwnershipType: true, bankNotifyRequested: true },
        })
      : null,
    !isRep
      ? prisma.partneringPhysician.findUnique({
          where:  { id: request.userId },
          select: { id: true, firstName: true, lastName: true, email: true, nameOfPractice: true, bankName: true, bankAccountName: true, bankAccountNumber: true, routingNumber: true, bankAccountType: true, bankOwnershipType: true, bankNotifyRequested: true },
        })
      : null,
  ]);

  const user     = rep ?? physician;
  const userName = user ? `${user.firstName} ${user.lastName}` : "Unknown";
  const period   = payoutPeriodLabel(request.periodKey, request.periodFromKey) ?? parsePeriod(request.note, request.createdAt);
  // Deductions taken off this payout (refunds after an earlier payout)
  const deductions = request.status === "PENDING" ? await prisma.commissionLine.findMany({
    where:  { payoutId: request.id, status: "PENDING", kind: "DEDUCTION" },
    select: { orderNumber: true, amount: true },
  }) : [];

  // The orders this payout covers, with the commission actually paid for each
  // (after refund clawbacks): the same list as the PDF statement, so the
  // rows add up to the request amount.
  const statement = await getPayoutStatementOrders({
    userId:           request.userId,
    userRole:         request.userRole,
    requestCreatedAt: request.snapshotAt ?? request.createdAt,
    periodKey:        request.periodKey,
    requestId: request.id,
  });
  const details = await prisma.order.findMany({
    where:  { orderNumber: { in: statement.map((o) => o.orderNumber) } },
    select: {
      id: true, orderNumber: true, status: true, total: true, returnedTotal: true, items: true,
      salesRepCommissionAmount: true, physicianCommissionAmount: true,
    },
  });
  const byNumber = new Map(details.map((o) => [o.orderNumber, o]));
  const orders = statement
    .flatMap((st) => {
      const o = byNumber.get(st.orderNumber);
      if (!o) return [];
      const full = isRep ? o.salesRepCommissionAmount : o.physicianCommissionAmount;
      return [{ ...o, createdAt: st.createdAt, commission: st.amount, rate: st.rate, fullCommission: full, excluded: st.excluded ?? null, deduction: st.kind === "DEDUCTION" ? st.description ?? "Taken back (refund after payout)" : null, modified: !!st.modified }];
    })
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  // Wallet adjustments made by the admin in the same payout
  const adjustments = statement.filter((st) => !byNumber.has(st.orderNumber));

  const totalCommission = statement.reduce((s, o) => s + o.amount, 0);
  // After refunds, as on the Doctor / Rep Summary: refunded or cancelled orders count nothing
  const revenueOf = (o: { status: string; total: number; returnedTotal: number | null }) =>
    o.status === "REFUNDED" || o.status === "CANCELLED" ? 0 : Math.max(0, o.total - (o.returnedTotal ?? 0));
  // A deduction's order was paid (and counted) in an earlier payout
  const totalRevenue = orders.filter((o) => !o.deduction).reduce((s, o) => s + revenueOf(o), 0);
  // As on the payout list: no Approve without complete bank details (the approval refuses it too)
  const bank = bankDetailsComplete(user) ? "ok" : bankDetailsPartial(user) ? "partial" : "none";

  return (
    <div className="max-w-6xl">
      {/* Back */}
      <Link
        href="/admin/withdrawals"
        className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700 mb-6 transition-colors"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
        </svg>
        Back to Commission Payouts
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between mb-6 gap-4 flex-wrap">
        <div className="flex items-center gap-4">
          <div className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 ${
            isRep ? "bg-teal-50" : "bg-indigo-50"
          }`}>
            <span className={`text-lg font-bold ${isRep ? "text-[#3DBFA4]" : "text-indigo-600"}`}>
              {user ? `${user.firstName[0]}${user.lastName[0]}` : "?"}
            </span>
          </div>
          <div>
            <div className="flex items-center gap-2 mb-0.5">
              <h1 className="text-xl font-bold text-gray-900">{userName}</h1>
              <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                isRep
                  ? "bg-teal-50 text-[#3DBFA4] border-teal-200"
                  : "bg-indigo-50 text-indigo-600 border-indigo-200"
              }`}>
                {isRep ? "Medical Rep" : "Doctor"}
              </span>
            </div>
            <p className="text-sm text-gray-400">{user?.email}</p>
            {!isRep && (physician as { nameOfPractice?: string | null } | null)?.nameOfPractice && (
              <p className="text-xs text-gray-400">{(physician as { nameOfPractice?: string | null })?.nameOfPractice}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="text-right">
            <p className="text-xs text-gray-400">Payout request</p>
            <p className="text-lg font-black text-gray-800">{fmt(request.amount)}</p>
            <p className="text-xs text-gray-400">{period}</p>
          </div>
          {request.status === "PENDING" && (
            <WithdrawalDetailActions
              requestId={request.id}
              amount={request.amount}
              userName={userName}
              userEmail={user?.email ?? ""}
              period={period}
              breakdown={deductionBreakdown(request.amount, deductions)}
              locked={payoutsLockedFor(user?.email)}
              bank={bank}
              userId={request.userId}
              userRole={request.userRole}
              notified={!!user?.bankNotifyRequested}
              unfinished={!!request.periodKey && request.periodKey >= periodKeyOf(new Date())}
            />
          )}
          {request.status === "APPROVED" && (
            <span className="inline-flex px-3 py-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-bold">
              Approved
            </span>
          )}
          {request.status === "REJECTED" && (
            <span className="inline-flex px-3 py-1.5 bg-red-50 text-red-600 border border-red-200 rounded-lg text-xs font-bold">
              Rejected
            </span>
          )}
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-4 mb-6">
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-5 py-4">
          <p className="text-xs text-gray-400 mb-1">Commission Orders</p>
          <p className="text-xl font-bold text-gray-800">{statementCounts(statement).orders}</p>
          {statementCounts(statement).deductions > 0 && (
            <p className="text-[10px] text-red-500">+ {statementCounts(statement).deductions} deduction{statementCounts(statement).deductions !== 1 ? "s" : ""}</p>
          )}
        </div>
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-5 py-4">
          <p className="text-xs text-gray-400 mb-1">Total Revenue</p>
          <p className="text-xl font-bold text-gray-800">{fmt(totalRevenue)}</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-5 py-4">
          <p className="text-xs text-gray-400 mb-1">Total Commission</p>
          <p className={`text-xl font-bold ${totalCommission < 0 ? "text-red-600" : "text-emerald-600"}`}>{fmt(totalCommission)}</p>
        </div>
      </div>

      {/* Orders table */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
        {orders.length === 0 && adjustments.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center mb-4">
              <svg className="w-6 h-6 text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
            </div>
            <p className="text-sm text-gray-400">No commission orders found for this user</p>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50/60">
                <th className="text-left px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Order #</th>
                <th className="text-left px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Date</th>
                <th className="text-left px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Status</th>
                <th className="text-left px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Product(s)</th>
                <th className="text-right px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Total</th>
                <th className="text-right px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Commission</th>
                <th className="px-5 py-3.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {orders.map((order) => {
                const commAmt  = order.commission;
                const commRate = order.rate;
                const badge    = STATUS_BADGE[order.status] ?? { label: order.status, cls: "bg-gray-50 text-gray-500 border-gray-200" };
                const products = extractProducts(Array.isArray(order.items) ? order.items as unknown[] : []);

                return (
                  <tr key={order.id} className="hover:bg-gray-50/40 transition-colors">
                    <td className="px-5 py-4">
                      <span className="font-mono text-xs font-semibold text-gray-700 bg-gray-100 px-2 py-1 rounded">
                        #{order.orderNumber}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-xs text-gray-500">
                      {formatDate(order.createdAt)}
                    </td>
                    <td className="px-5 py-4">
                      <span className={`inline-flex px-2 py-0.5 border rounded-full text-[10px] font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-xs text-gray-600 max-w-[220px]">
                      <span className="line-clamp-2" title={products}>{products}</span>
                    </td>
                    <td className="px-5 py-4 text-right">
                      {/* After refunds, the same as Total Revenue above */}
                      <p className="text-sm font-semibold text-gray-800">{fmt(revenueOf(order))}</p>
                      {revenueOf(order) !== order.total && (
                        <p className="text-[10px] text-gray-400 whitespace-nowrap">
                          <span className="line-through">{fmt(order.total)}</span>
                          {order.status === "CANCELLED" ? " · cancelled" : order.status === "REFUNDED" ? " · refunded" : ` · ${fmt(order.returnedTotal ?? 0)} refunded`}
                        </p>
                      )}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <p className={`text-sm font-bold ${commAmt < 0 ? "text-red-600" : "text-emerald-600"}`}>{fmt(commAmt)}</p>
                      {order.deduction && (
                        <p className="text-[10px] text-red-500">Deduction · {order.deduction}</p>
                      )}
                      {order.excluded && (
                        <p className="text-[10px] font-semibold text-red-500">{order.excluded} · not included</p>
                      )}
                      {!order.deduction && order.fullCommission - commAmt > 0.004 && (
                        <p className="text-[10px] text-orange-500">
                          <span className="line-through text-gray-400 mr-1">{fmt(order.fullCommission)}</span>
                          −{fmt(order.fullCommission - commAmt)} refunded
                        </p>
                      )}
                      {!order.deduction && <p className="text-[10px] text-gray-400">{order.modified ? "Modified" : `${commRate}%`}</p>}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <a
                        href={adminOrderHref(order.orderNumber)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open in WooCommerce (new tab)"
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#5BB8D4] hover:text-[#3a9db8] transition-colors"
                      >
                        View <span aria-hidden>↗</span>
                      </a>
                    </td>
                  </tr>
                );
              })}
              {adjustments.map((a, i) => (
                <tr key={`adj-${i}`}>
                  <td className="px-5 py-4 text-xs font-semibold text-gray-700" colSpan={2}>{a.description || "Wallet adjustment"}</td>
                  <td className="px-5 py-4 text-xs text-gray-500" colSpan={3}>{formatDate(a.createdAt)}</td>
                  <td className="px-5 py-4 text-right text-sm font-bold text-emerald-600">{fmt(a.amount)}</td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
