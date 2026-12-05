import { notFound, redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/dal";
import { prisma } from "@/lib/db/prisma";
import { syncOrderToWoo, SYNC } from "@/lib/orders/woo-sync";
import { wpAdmin } from "@/lib/woo/admin-links";

// Every order link in the admin area comes here: the order opens in
// WooCommerce, where it is handled. An order not in WooCommerce yet (just
// placed, or its send failed) is sent now; if that does not work either, this
// site's order page opens and says so.
export default async function AdminOrderByNumber({ params }: { params: Promise<{ orderNumber: string }> }) {
  await requireAdmin();
  const { orderNumber } = await params;
  const find = () => prisma.order.findUnique({ where: { orderNumber }, select: { id: true, wooOrderId: true, wooSyncStatus: true } });
  let order = await find();
  if (!order) notFound();

  if (!order.wooOrderId && (order.wooSyncStatus === SYNC.PENDING || order.wooSyncStatus === SYNC.SYNCING)) {
    const r = await syncOrderToWoo(order.id).catch(() => null);
    // Another send is running (the checkout's own): wait for it a little
    for (let i = 0; r && !r.ok && r.skipped && i < 10; i++) {
      await new Promise((res) => setTimeout(res, 1500));
      order = await find();
      if (!order || order.wooOrderId || order.wooSyncStatus !== SYNC.SYNCING) break;
    }
    order = await find();
    if (!order) notFound();
  }

  redirect(order.wooOrderId ? wpAdmin.editOrder(order.wooOrderId) : `/admin/orders/${order.id}`);
}
