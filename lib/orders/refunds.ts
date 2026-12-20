import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { OrderStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db/prisma";
import { sendMail } from "@/lib/email/mailer";
import { orderRefundEmail, orderPageLink } from "@/lib/email/templates";
import { reconcileOrderCommission } from "@/lib/commission/lines";
import { addOwedToUser } from "@/lib/commission/adjustments";
import { addWooOrderNote, getWooRefund, REFUND_ID_KEY, updateWooOrder, type WooOrderDetail, type WooRefund } from "@/lib/woo/orders";
import { commissionNet, CUTS_META_KEY, reviewManaged } from "./commission-review";
import { recordCommissionEvent } from "./commission-history";
import { rejectAwaitingCommission } from "./commission-cancel";
import { STATUS_META_KEY } from "./woo-status";

// Refunds are made in WP admin only. Each Woo refund is picked up when the
// order is brought up to date (webhook, cron, opening it) and recorded here
// (OrderRefund, the order's returned total and clawbacks, its status). The
// money goes back the way it was paid: a wallet order to the wallet, a card
// order in Stripe (WooCommerce cannot reach the Stripe payment, which was
// taken here). A Stripe refund that fails is kept with its error and tried
// again by the cron; the team is alerted. Refunds tagged with our id
// (REFUND_ID_KEY) were made from the Pronuvia admin before and are skipped.
//
// Commission follows the order: a refund cuts each role's commission by the
// refunded share of the items (a full refund cuts all of it), at any stage.
// Unpaid commission goes down; commission already paid out comes off the
// user's next payout (a deduction line, lib/commission/lines); a rejected one
// only has its amount cut for when it is approved. Each cut is in the
// Commission History, and the WP Commissions box shows it (CUTS_META_KEY).

export type RefundLine  = { index: number; returnedQty: number };
export type StoredRefundItem = { index: number; returnedQty: number; lineTotal: number };
type RefundMethod = "manual" | "stripe" | "wallet";

type OrderItem = { productId: string; variationId?: number | null; title: string; variantSize: string; unitPrice: number; quantity: number; lineTotal: number };

const ALERT_TO = "sales1.pronuvia@gmail.com";
const round2 = (n: number) => parseFloat(n.toFixed(2));

const ORDER_SELECT = {
  id: true, orderNumber: true, status: true, total: true, subtotal: true, items: true,
  salesRepId: true, physicianId: true,
  salesRepCommissionAmount: true, physicianCommissionAmount: true,
  commissionPaid: true, wooOrderId: true,
  salesRepCommissionReview: true, physicianCommissionReview: true,
  returnedAt: true, returnedTotal: true, returnReason: true,
  salesRepClawback: true, physicianClawback: true,
  stripePaymentIntentId: true,
  customerEmail: true, customerPhone: true, shippingRate: true, paymentMethod: true, createdAt: true,
  billingAddress: true, shippingAddress: true, notes: true,
  couponCode: true, discountAmount: true, placedBySalesRep: true,
  salesRep:  { select: { email: true } },
  physician: { select: { email: true, firstName: true } },
} satisfies Prisma.OrderSelect;

type RefundOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

type Plan = { lines: RefundLine[]; isFull: boolean; stored: StoredRefundItem[]; eventTotal: number };

/** Quantities still refundable per item, after earlier refunds. */
async function remainingQuantities(order: RefundOrder): Promise<{ items: OrderItem[]; remaining: Map<number, number>; count: number }> {
  const items = order.items as unknown as OrderItem[];
  const refunds = await prisma.orderRefund.findMany({ where: { orderId: order.id } });
  const refunded = new Map<number, number>();
  for (const r of refunds) {
    if (!r.items) items.forEach((it, i) => refunded.set(i, it.quantity));   // legacy full refund
    else for (const ri of r.items as StoredRefundItem[]) refunded.set(ri.index, (refunded.get(ri.index) ?? 0) + ri.returnedQty);
  }
  const remaining = new Map(items.map((it, i) => [i, Math.max(0, it.quantity - (refunded.get(i) ?? 0))]));
  return { items, remaining, count: refunds.length };
}

function plan(items: OrderItem[], remaining: Map<number, number>, lines: RefundLine[] | null): Plan | string {
  const total = [...remaining.values()].reduce((s, v) => s + v, 0);
  if (total === 0) return "All items on this order have already been refunded.";

  let chosen: RefundLine[];
  let isFull: boolean;
  if (lines === null) {
    chosen = items.map((_, i) => ({ index: i, returnedQty: remaining.get(i) ?? 0 })).filter((l) => l.returnedQty > 0);
    isFull = true;
  } else {
    chosen = lines.filter((l) => l.returnedQty > 0);
    if (!chosen.length) return "No items selected for refund.";
    for (const l of chosen) {
      const left = remaining.get(l.index) ?? 0;
      if (l.returnedQty > left) return `Item #${l.index + 1} exceeds remaining refundable quantity (${left}).`;
    }
    isFull = items.every((_, i) => {
      const left = remaining.get(i) ?? 0;
      return left === 0 || (chosen.find((l) => l.index === i)?.returnedQty ?? 0) >= left;
    });
  }

  const stored = chosen.map((l) => {
    const item = items[l.index];
    return { index: l.index, returnedQty: l.returnedQty, lineTotal: round2((item?.lineTotal ?? 0) * (item ? l.returnedQty / item.quantity : 0)) };
  });
  const eventTotal = round2(stored.reduce((s, x) => s + x.lineTotal, 0));
  if (eventTotal <= 0) return "Refund amount is zero.";
  return { lines: chosen, isFull, stored, eventTotal };
}

/**
 * Records one refund here: the OrderRefund, a wallet credit for wallet
 * refunds, the commission clawback, the order's totals and status, and the
 * refund email. Returns null when this Woo refund was already recorded.
 */
async function record(order: RefundOrder, p: Plan, opts: {
  refundNumber: number;
  amount:       number;               // money back to the customer
  method:       RefundMethod | null;
  reason:       string;
  wooRefundId?:    number | null;
  source:       "pronuvia" | "woocommerce";
}): Promise<{ id: string; salesRepClawback: number; physicianClawback: number } | null> {
  const repLeft = Math.max(0, order.salesRepCommissionAmount  - (order.salesRepClawback  ?? 0));
  const drLeft  = Math.max(0, order.physicianCommissionAmount - (order.physicianClawback ?? 0));
  const share   = Math.min(1, p.eventTotal / (order.subtotal > 0 ? order.subtotal : order.total));
  // The refunded share of each commission (all that is left on a full refund)
  const managed = reviewManaged(order);
  const salesRepClawback  = p.isFull ? repLeft : round2(Math.min(repLeft, order.salesRepCommissionAmount  * share));
  const physicianClawback = p.isFull ? drLeft  : round2(Math.min(drLeft,  order.physicianCommissionAmount * share));

  let refund;
  try {
    refund = await prisma.orderRefund.create({
      data: {
        orderId:              order.id,
        refundNumber:         opts.refundNumber,
        items:                p.stored as object[],
        total:                opts.amount,
        salesRepClawback,
        physicianClawback,
        reason:               opts.reason.trim() || null,
        customerRefundMethod: opts.amount > 0 ? opts.method : null,
        customerRefundAmount: opts.amount > 0 ? opts.amount : null,
        wooRefundId:          opts.wooRefundId ?? null,
        source:               opts.source,
      },
    });
  } catch (e) {
    // The unique index on wooRefundId: another update imported it already
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return null;
    throw e;
  }

  // An order paid with wallet credit (before the wallet was removed): the
  // money goes back to the payer with their next payout
  if (opts.method === "wallet" && opts.amount > 0) {
    const payer = order.physicianId
      ? { role: "PHYSICIAN" as const, id: order.physicianId }
      : order.salesRepId ? { role: "SALES_REP" as const, id: order.salesRepId } : null;
    if (payer) {
      await addOwedToUser({
        userId: payer.id, userRole: payer.role, orderId: order.id, orderNumber: order.orderNumber, amount: opts.amount,
        note: `Refund #${opts.refundNumber} on order #${order.orderNumber} (paid with wallet credit)`, key: `wallet-refund:${refund.id}`,
      });
    }
  }

  // Commission in payout or paid out: what the cut takes off it (the
  // commission line is brought in step below, after the order is saved)
  for (const [role, id, cut, amount, claw, review] of [
    ["SALES_REP", order.salesRepId, salesRepClawback, order.salesRepCommissionAmount, order.salesRepClawback, order.salesRepCommissionReview],
    ["PHYSICIAN", order.physicianId, physicianClawback, order.physicianCommissionAmount, order.physicianClawback, order.physicianCommissionReview],
  ] as const) {
    if (!id || cut <= 0) continue;
    const debit = order.commissionPaid ? round2(commissionNet(review, amount, claw) - commissionNet(review, amount, (claw ?? 0) + cut)) : 0;
    const before = round2(Math.max(0, amount - (claw ?? 0)));
    await recordCommissionEvent({
      key: `order-refund:${refund.id}:${role}`, orderId: order.id, userRole: role, action: "ORDER_REFUND",
      amount: round2(before - cut), previousAmount: before, walletChange: debit ? -debit : null,
      note: `Refund #${opts.refundNumber}: ${p.isFull ? "order fully refunded" : `$${p.eventTotal.toFixed(2)} of $${order.subtotal.toFixed(2)} refunded`}${opts.reason.trim() ? ` (${opts.reason.trim()})` : ""}`,
    });
  }

  await prisma.order.update({
    where: { id: order.id },
    data: {
      ...(p.isFull && { status: OrderStatus.REFUNDED, ...(!managed && { commissionPaid: false }) }),
      returnedAt:        order.returnedAt ?? new Date(),
      returnReason:      opts.reason.trim() || order.returnReason || null,
      returnedTotal:     round2((order.returnedTotal ?? 0) + opts.amount),
      salesRepClawback:  round2((order.salesRepClawback  ?? 0) + salesRepClawback),
      physicianClawback: round2((order.physicianClawback ?? 0) + physicianClawback),
    },
  });

  // The WP Commissions box shows what order refunds cut
  if (order.wooOrderId && (salesRepClawback > 0 || physicianClawback > 0)) {
    const all = await prisma.orderRefund.findMany({ where: { orderId: order.id }, select: { salesRepClawback: true, physicianClawback: true } });
    const cuts = {
      physician: round2(all.reduce((t, r) => t + r.physicianClawback, 0)),
      sales_rep: round2(all.reduce((t, r) => t + r.salesRepClawback, 0)),
    };
    await updateWooOrder(order.wooOrderId, { meta_data: [{ key: CUTS_META_KEY, value: JSON.stringify(cuts) }] })
      .catch((e) => console.error(`[refunds] order ${order.orderNumber}: commission cut not sent to WooCommerce:`, e));
  }

  // Fully refunded: commission still awaiting review is rejected too
  if (p.isFull) await rejectAwaitingCommission(order.id, "refunded");
  // The commission lines follow the cut: unpaid commission goes down, paid
  // commission comes off the user's next payout
  await reconcileOrderCommission(order.id);

  await refundEmail(order, p, opts.amount, opts.reason);
  return { id: refund.id, salesRepClawback, physicianClawback };
}

async function refundEmail(order: RefundOrder, p: Plan, amount: number, reason: string) {
  const items = order.items as unknown as OrderItem[];
  // As the order confirmation: the patient's email, and a copy (with a View
  // Order button) to whoever entered the order: the rep for a rep's order,
  // otherwise the doctor (their own order, or one the admin placed for them).
  const patient = order.customerEmail?.trim() || null;
  const byRep   = order.placedBySalesRep && !!order.salesRep?.email;
  const placer  = byRep ? order.salesRep!.email : order.physician?.email ?? null;
  const placerRole: "SALES_REP" | "PHYSICIAN" = byRep ? "SALES_REP" : "PHYSICIAN";
  if (!patient && !placer) return;
  const data = {
    orderNumber:     order.orderNumber,
    orderDate:       order.createdAt,
    refundAmount:    amount || p.eventTotal,
    partial:         !p.isFull,
    reason:          reason.trim() || null,
    note:            reason.trim() || null,
    items: p.lines.map((l) => ({
      title: items[l.index].title, variantSize: items[l.index].variantSize, quantity: l.returnedQty,
      unitPrice: items[l.index].unitPrice, lineTotal: round2(items[l.index].unitPrice * l.returnedQty),
    })),
    subtotal:        order.subtotal,
    shippingCost:    order.shippingRate ?? 0,
    couponCode:      order.couponCode ?? null,
    discountAmount:  order.discountAmount ?? 0,
    paymentMethod:   order.paymentMethod ?? null,
    billingAddress:  order.billingAddress ?? null,
    shippingAddress: order.shippingAddress ?? null,
    contactEmail:    order.customerEmail ?? null,
    contactPhone:    order.customerPhone ?? null,
  };
  // Each email on its own: one failing must not stop the other
  if (patient) {
    try {
      const { subject, html } = orderRefundEmail(data);
      await sendMail({ to: patient, subject, html, type: "Order Refund", relatedId: order.orderNumber });
    } catch (e) {
      console.error("[refunds] refund email failed:", e);
    }
  }
  if (placer && placer.toLowerCase() !== patient?.toLowerCase()) {
    try {
      const { subject, html } = orderRefundEmail({ ...data, viewOrderLink: orderPageLink(placerRole, order.orderNumber) });
      await sendMail({ to: placer, subject, html, type: "Order Refund", relatedId: order.orderNumber });
    } catch (e) {
      console.error("[refunds] refund copy email failed:", e);
    }
  }
}

// ── refunds made in WP admin ──

/**
 * All products of a Woo order refunded, whatever was kept (the shipping fee).
 * In WP admin a refund can be entered with a quantity, or with only an amount
 * (quantity 0): a product counts as refunded when its whole quantity or its
 * whole amount has been, over all the refunds given. An amount entered without
 * any product counts towards the products together; refunded shipping and fees
 * never do.
 */
export function allProductsRefunded(orderLines: WooOrderDetail["line_items"], refunds: WooRefund[]): boolean {
  if (!orderLines.length) return false;
  const money = (l: { total: string; total_tax?: string }) => Math.abs(Number(l.total)) + Math.abs(Number(l.total_tax ?? 0));
  const sum   = (ls: { total: string; total_tax?: string }[] = []) => ls.reduce((t, l) => t + money(l), 0);

  const back = new Map<number, { qty: number; amount: number }>();
  let total = 0;
  for (const r of refunds) {
    if (!r.line_items.length) {
      total += Math.max(0, Math.abs(Number(r.amount)) - sum(r.shipping_lines) - sum(r.fee_lines));
      continue;
    }
    total += sum(r.line_items);
    for (const l of r.line_items) {
      const id = Number(l.meta_data?.find((m) => m.key === "_refunded_item_id")?.value);
      const b  = back.get(id) ?? { qty: 0, amount: 0 };
      back.set(id, { qty: b.qty + Math.abs(l.quantity), amount: b.amount + money(l) });
    }
  }
  const reached = (amount: number, of: number) => of > 0 && round2(amount) >= round2(of);
  return reached(total, sum(orderLines)) || orderLines.every((l) => {
    const b = back.get(l.id);
    return !!b && (b.qty >= l.quantity || reached(b.amount, money(l)));
  });
}

/**
 * Records refunds found on the Woo order that we did not make (WP admin, or
 * Woo's own refund when its status was set to Refunded there).
 */
export async function importWooRefunds(orderId: string, w: WooOrderDetail): Promise<void> {
  if (!w.refunds?.length) return;
  const known = new Set((await prisma.orderRefund.findMany({
    where: { orderId, wooRefundId: { in: w.refunds.map((r) => r.id) } }, select: { wooRefundId: true },
  })).map((r) => r.wooRefundId));

  let recorded = false;
  // Oldest first, so refund numbers follow the order they were made in
  const oldestFirst = [...w.refunds].reverse();
  const loaded = new Map<number, Promise<WooRefund>>();
  const load = (id: number) => {
    if (!loaded.has(id)) loaded.set(id, getWooRefund(w.id, id));
    return loaded.get(id)!;
  };
  for (const [n, summary] of oldestFirst.entries()) {
    if (known.has(summary.id)) continue;
    const refund = await load(summary.id);
    if (refund.meta_data.some((m) => m.key === REFUND_ID_KEY)) continue;   // one of ours, being saved

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: ORDER_SELECT });
    const { items, remaining, count } = await remainingQuantities(order);
    const amount = round2(Math.abs(Number(refund.amount)));

    // Items refunded in Woo → ours by product / variation
    const lines: RefundLine[] = [];
    for (const rl of refund.line_items) {
      let qty = Math.abs(rl.quantity);
      for (let i = 0; i < items.length && qty > 0; i++) {
        const it = items[i];
        const same = it.variationId ? it.variationId === rl.variation_id : Number(it.productId) === rl.product_id;
        const already = lines.find((l) => l.index === i)?.returnedQty ?? 0;
        const left = (remaining.get(i) ?? 0) - already;
        if (!same || left <= 0) continue;
        const take = Math.min(qty, left);
        const existing = lines.find((l) => l.index === i);
        if (existing) existing.returnedQty += take; else lines.push({ index: i, returnedQty: take });
        qty -= take;
      }
    }

    let p: Plan | string;
    if (lines.length) p = plan(items, remaining, lines);
    else if (w.status === "refunded") p = plan(items, remaining, null);          // whole order refunded
    else {
      // Money only, no items: the commission share follows the amount
      const left = [...remaining.values()].reduce((s, v) => s + v, 0);
      p = left === 0 ? "nothing left" : { lines: [], isFull: false, stored: [], eventTotal: Math.min(amount, order.subtotal) };
    }
    // Entered by amount (quantity 0), but with it every product is refunded:
    // the same as a refund of all that is left
    if (typeof p !== "string" && !p.isFull
      && allProductsRefunded(w.line_items, await Promise.all(oldestFirst.slice(0, n + 1).map((r) => load(r.id))))) {
      p = plan(items, remaining, null);
    }
    if (typeof p === "string") continue;

    const wallet = order.paymentMethod === "WALLET";
    const how    = wooRefundKind(refund, { wallet, stripe: !!order.stripePaymentIntentId });
    const done = await record(order, p, {
      refundNumber: count + 1, amount, method: how === "card" ? "stripe" : how === "wallet" ? "wallet" : "manual",
      reason: refund.reason || "Refunded in WooCommerce", wooRefundId: refund.id, source: "woocommerce",
    });
    if (done) recorded = true;
    if (!done || amount <= 0) continue;
    if (how === "card") await refundCard(done.id, { first: true });
    else if (how === "no-card") await alert(order.orderNumber, `Order ${order.orderNumber}: card refund asked, but no card payment found`,
      `A $${amount.toFixed(2)} refund was made "via Stripe" on order ${order.orderNumber} in WP admin, but this site has no Stripe payment for the order, so no money was sent back automatically: return it to the customer by hand.`);
    // "manual": only a record of money already returned outside the system;
    // the note makes clear later which refunds went to the card
    else if (how === "manual") await wooNote(order.wooOrderId, `Refund of $${amount.toFixed(2)} recorded manually${order.stripePaymentIntentId ? " — card not refunded" : ""}.`);
  }

  // All products refunded (shipping may be kept): Refunded on the Woo order too
  if (recorded && w.status !== "refunded" && await markRefundedInWoo(orderId)) {
    // The caller goes on with this copy of the Woo order: keep it in step
    w.status = "refunded";
    w.meta_data = [...(w.meta_data ?? []).filter((m) => m.key !== STATUS_META_KEY), { key: STATUS_META_KEY, value: OrderStatus.REFUNDED }];
  }
}

/**
 * Sets a REFUNDED order to Refunded in WooCommerce. The meta tells the
 * Pronuvia Card Refunds plugin (1.2.0+) to keep WooCommerce from refunding
 * what is left (a kept shipping fee) by itself.
 */
export async function markRefundedInWoo(orderId: string): Promise<boolean> {
  const o = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, wooOrderId: true, orderNumber: true } });
  if (o?.status !== OrderStatus.REFUNDED || !o.wooOrderId) return false;
  try {
    await updateWooOrder(o.wooOrderId, { status: "refunded", meta_data: [{ key: STATUS_META_KEY, value: OrderStatus.REFUNDED }] });
    return true;
  } catch (e) {
    console.error(`[refunds] order ${o.orderNumber}: Refunded status not sent to WooCommerce:`, e);
    return false;
  }
}

/**
 * What a refund made in WP admin means for the money, the same as on login2:
 * - "Refund … via Stripe" (WooCommerce went through the order's gateway, so
 *   refunded_payment is true) sends the amount back to the card ("card"), or,
 *   with no Stripe payment on our side, can't ("no-card": the team is told);
 * - "Refund … manually" only records money already returned outside the
 *   system ("manual"): the card is never touched;
 * - wallet orders: the refund goes back to the wallet ("wallet").
 */
export function wooRefundKind(refund: { refunded_payment?: boolean }, order: { wallet: boolean; stripe: boolean }): "card" | "no-card" | "manual" | "wallet" {
  if (order.wallet) return "wallet";
  if (refund.refunded_payment !== true) return "manual";
  return order.stripe ? "card" : "no-card";
}

function alert(orderNumber: string, subject: string, text: string) {
  return sendMail({ to: ALERT_TO, type: "WooCommerce Refund Alert", relatedId: orderNumber, subject, html: `<p>${text}</p>` })
    .catch((e) => console.error("[refunds] alert email failed:", e));
}

/**
 * Sends a WP admin refund back to the card in Stripe, once: a Stripe refund
 * already made for this record (found by its metadata) is taken instead of a
 * new one, and the idempotency key covers repeats in a row. On failure the
 * error is kept for the cron; the team is told the first time.
 */
async function refundCard(refundId: string, opts: { first: boolean }): Promise<boolean> {
  const r = await prisma.orderRefund.findUniqueOrThrow({ where: { id: refundId } });
  if (r.stripeRefundId) return true;
  const order = await prisma.order.findUniqueOrThrow({ where: { id: r.orderId }, select: { orderNumber: true, stripePaymentIntentId: true, wooOrderId: true } });
  const amount = r.customerRefundAmount ?? 0;
  if (!order.stripePaymentIntentId || amount <= 0) return false;

  let error: string;
  try {
    const { stripe } = await import("@/lib/stripe/server");
    if (!stripe) throw new Error("Stripe is not configured on this server.");
    const made = (await stripe.refunds.list({ payment_intent: order.stripePaymentIntentId, limit: 100 })).data
      .find((x) => x.metadata?.pronuvia_refund_id === r.id && x.status !== "failed" && x.status !== "canceled");
    const stripeRefund = made ?? await stripe.refunds.create(
      { payment_intent: order.stripePaymentIntentId, amount: Math.round(amount * 100),
        metadata: { pronuvia_refund_id: r.id, order_number: order.orderNumber, woo_refund_id: String(r.wooRefundId ?? "") } },
      { idempotencyKey: `woo-refund-${r.orderId}-${r.wooRefundId ?? r.id}` },
    );
    await prisma.orderRefund.update({ where: { id: r.id }, data: { stripeRefundId: stripeRefund.id, stripeRefundError: null } });
    // The WP order shows that the money went back to the card
    await wooNote(order.wooOrderId, `Refunded $${amount.toFixed(2)} to the customer's card via Stripe (${stripeRefund.id}).`);
    return true;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  console.error(`[refunds] order ${order.orderNumber}: Stripe refund failed:`, error);
  await prisma.orderRefund.update({ where: { id: r.id }, data: { stripeRefundError: error } });
  if (opts.first) {
    await wooNote(order.wooOrderId, `Card refund of $${amount.toFixed(2)} failed in Stripe: ${error}. It is tried again once a day; if it keeps failing, refund the card in the Stripe dashboard.`);
    await alert(order.orderNumber, `Order ${order.orderNumber}: Stripe refund failed, will retry`,
      `A $${amount.toFixed(2)} refund was made on order ${order.orderNumber} in WP admin, but Stripe did not take the card refund: ${error}. It is tried again once a day; if it keeps failing, refund the card in the Stripe dashboard.`);
  }
  return false;
}

/** A private note on the WP order (best effort: the refund itself is already recorded). */
function wooNote(wooOrderId: number | null, text: string) {
  if (!wooOrderId) return Promise.resolve();
  return addWooOrderNote(wooOrderId, text, false)
    .then(() => undefined)
    .catch((e) => console.error(`[refunds] note on Woo order #${wooOrderId} not added:`, e));
}

/** Cron: card refunds from WP admin that Stripe did not take yet (last 30 days). */
export async function retryStripeRefunds(): Promise<{ retried: number; refunded: number }> {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const rows = await prisma.orderRefund.findMany({
    where:  { stripeRefundError: { not: null }, processedAt: { gte: since }, OR: [{ stripeRefundId: null }, { stripeRefundId: { isSet: false } }] },
    select: { id: true },
  });
  let refunded = 0;
  for (const r of rows) if (await refundCard(r.id, { first: false })) refunded++;
  return { retried: rows.length, refunded };
}
