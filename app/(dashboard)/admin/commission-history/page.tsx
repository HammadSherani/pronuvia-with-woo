import { requireAdmin }          from "@/lib/auth/dal";
import { prisma }               from "@/lib/db/prisma";
import { PageHeader }           from "@/components/admin/page-header";
import { CommissionHistoryClient, type HistoryRow, type OrderRow } from "@/components/admin/commission-history-client";

export const metadata = { title: "Payout History – Pronuvia Admin" };

function fmt(n: number) {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export default async function CommissionHistoryPage() {
  await requireAdmin();

  // Only APPROVED requests — these are completed payouts. snapshotAt is when
  // the payout was approved (createdAt is when the payout was first drawn up).
  const approved = await prisma.withdrawRequest.findMany({
    where:   { status: "APPROVED" },
    orderBy: { createdAt: "desc" },
    select:  { id: true, userId: true, userRole: true, amount: true, note: true, adminNote: true, createdAt: true, snapshotAt: true },
  });
  const paidOn = (r: { snapshotAt: Date | null; createdAt: Date }) => r.snapshotAt ?? r.createdAt;

  const repIds = [...new Set(approved.filter((r) => r.userRole === "SALES_REP").map((r) => r.userId))];
  const docIds = [...new Set(approved.filter((r) => r.userRole === "PHYSICIAN").map((r) => r.userId))];

  const [reps, physicians, lines] = await Promise.all([
    repIds.length
      ? prisma.salesRepresentative.findMany({
          where:  { id: { in: repIds } },
          select: { id: true, firstName: true, lastName: true, email: true },
        })
      : [],
    docIds.length
      ? prisma.partneringPhysician.findMany({
          where:  { id: { in: docIds } },
          select: { id: true, firstName: true, lastName: true, email: true },
        })
      : [],
    // What each payout paid: its own commission lines (orders, deductions, adjustments)
    approved.length
      ? prisma.commissionLine.findMany({
          where:  { payoutId: { in: approved.map((r) => r.id) } },
          select: { payoutId: true, orderId: true, orderNumber: true, kind: true, amount: true, periodKey: true, note: true },
        })
      : [],
  ]);

  const repMap = new Map(reps.map((r) => [r.id, r]));
  const docMap = new Map(physicians.map((p) => [p.id, p]));

  // Order dates for the lines that point at an order on this site
  const orderIds = [...new Set(lines.map((l) => l.orderId).filter((x): x is string => !!x))];
  const orderDates = new Map(
    (orderIds.length
      ? await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, createdAt: true } })
      : []
    ).map((o) => [o.id, o.createdAt.toISOString()]),
  );

  const linesByPayout = new Map<string, OrderRow[]>();
  for (const l of lines) {
    const arr = linesByPayout.get(l.payoutId!) ?? [];
    arr.push({
      orderNumber: l.orderNumber ?? "",
      kind:        l.kind,
      periodKey:   l.periodKey,
      createdAt:   l.orderId ? orderDates.get(l.orderId) ?? null : null,
      amount:      l.amount,
      note:        l.note,
    });
    linesByPayout.set(l.payoutId!, arr);
  }

  // One row per user — all their payouts merged, with the lines those payouts paid
  const grouped = new Map<string, HistoryRow & { userId: string }>();

  for (const request of approved) {
    const user = request.userRole === "PHYSICIAN" ? docMap.get(request.userId) : repMap.get(request.userId);
    if (!user) continue;

    const key = `${request.userRole}:${request.userId}`;
    const date = paidOn(request).toISOString();

    if (!grouped.has(key)) {
      grouped.set(key, {
        id:          request.id,
        userRole:    request.userRole as "PHYSICIAN" | "SALES_REP",
        userId:      request.userId,
        amount:      0,
        payoutCount: 0,
        orderCount:  0,
        note:        request.note,
        adminNote:   request.adminNote,
        createdAt:   date,
        user:        { firstName: user.firstName, lastName: user.lastName, email: user.email },
        orders:      [],
      });
    }

    const current = grouped.get(key)!;
    current.amount      += Number(request.amount || 0);
    current.payoutCount += 1;
    current.orders.push(...(linesByPayout.get(request.id) ?? []));
    // Most recent payout: its approval date and its note
    if (date > current.createdAt) {
      current.createdAt = date;
      current.adminNote = request.adminNote;
    }
  }
  // Orders paid: each order once (an order can appear again as a deduction)
  for (const g of grouped.values()) {
    g.orderCount = new Set(g.orders.filter((o) => o.amount > 0 && o.orderNumber && (o.kind === "ORDER" || o.kind === "OLD_SITE")).map((o) => o.orderNumber)).size;
  }

  const rows = [...grouped.values()].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const totalPaid   = rows.reduce((s, r) => s + r.amount, 0);
  const repTotal    = rows.filter((r) => r.userRole === "SALES_REP").reduce((s, r) => s + r.amount, 0);
  const doctorTotal = rows.filter((r) => r.userRole === "PHYSICIAN").reduce((s, r) => s + r.amount, 0);

  return (
    <div>
      <PageHeader
          title="Payout History"
        description="Record of all approved commission payouts"
      />

      {/* Summary tiles */}
      <div className="grid grid-cols-3 gap-5 mb-6">
        {[
          { label: "Total Paid Out", value: fmt(totalPaid),   color: "#3DBFA4", text: "text-[#3DBFA4]" },
          { label: "Medical Rep",    value: fmt(repTotal),    color: "#f59e0b", text: "text-amber-600" },
          { label: "Doctor",         value: fmt(doctorTotal), color: "#8b5cf6", text: "text-violet-600" },
        ].map((c) => (
          <div key={c.label} className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
            <div className="w-8 h-1 rounded-full mb-3" style={{ background: c.color }} />
            <p className={`text-xl font-bold ${c.text}`}>{c.value}</p>
            <p className="text-xs text-gray-500 mt-0.5">{c.label}</p>
          </div>
        ))}
      </div>

      <CommissionHistoryClient rows={rows} />
    </div>
  );
}
