import { notFound, redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/dal";
import { prisma } from "@/lib/db/prisma";

// An order by its number (e.g. right after "Place order" on behalf of a doctor) → its admin page
export default async function AdminOrderByNumber({ params }: { params: Promise<{ orderNumber: string }> }) {
  await requireAdmin();
  const { orderNumber } = await params;
  const order = await prisma.order.findUnique({ where: { orderNumber }, select: { id: true } });
  if (!order) notFound();
  redirect(`/admin/orders/${order.id}`);
}
