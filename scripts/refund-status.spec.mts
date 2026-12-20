// A refund made in WP admin → the order's status, email and commission, with the
// product's quantity entered or only its amount. On a TEST database, with a
// stand-in WooCommerce on this computer (no WordPress, no Stripe).
//
//   DATABASE_URL=<test db url> WP_MAIL_KEY= EMAIL_ALLOWLIST=nobody@example.invalid tsx --conditions=react-server --env-file=.env scripts/refund-status.spec.mts --db=<test db>
//
// It creates its own doctor, rep and orders and removes them at the end.
import { createServer } from "node:http";
import { prisma } from "@/lib/db/prisma";
import { refreshOrderFromWoo } from "@/lib/orders/order-woo";
import { allProductsRefunded } from "@/lib/orders/refunds";

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const dbName = new URL(process.env.DATABASE_URL!).pathname.replace(/^\//, "");
if (arg("db") !== dbName || dbName === "pronuvia") { console.error("Run on a test database, named with --db (never pronuvia)."); process.exit(1); }
if (process.env.WP_MAIL_KEY || process.env.EMAIL_ALLOWLIST !== "nobody@example.invalid") { console.error("Set WP_MAIL_KEY= and EMAIL_ALLOWLIST=nobody@example.invalid (no email may leave)."); process.exit(1); }

let failed = 0;
const check = (name: string, pass: boolean, detail: unknown = "") => { if (!pass) failed++; console.log(pass ? "PASS" : "FAIL", name, pass ? "" : JSON.stringify(detail)); };

// ── stand-in WooCommerce ──
type Line = { id: number; product_id: number; variation_id: number; quantity: number; total: string; total_tax: string };
type Refund = { id: number; amount: string; reason: string; refunded_payment: boolean; line_items: unknown[]; shipping_lines: unknown[]; fee_lines: unknown[]; meta_data: unknown[] };
type WOrder = { id: number; status: string; line_items: Line[]; refunds: { id: number; reason: string; total: string }[]; meta_data: { key: string; value: unknown }[]; date_modified_gmt: string; billing: object; shipping: object };
const store = new Map<number, { order: WOrder; refunds: Refund[]; puts: Record<string, unknown>[] }>();
const server = createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
    const m = new URL(req.url!, "http://x").pathname.match(/orders\/(\d+)(?:\/(refunds|notes)(?:\/(\d+))?)?$/);
    const s = m && store.get(Number(m[1]));
    const send = (d: unknown, code = 200) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(d)); };
    if (!m || !s) return send({ code: "not_found", message: "not found" }, 404);
    if (m[2] === "refunds") return send(m[3] ? s.refunds.find((r) => r.id === Number(m[3])) : s.refunds);
    if (m[2] === "notes") return send({ id: 1 });
    if (req.method === "PUT") {
      const b = JSON.parse(body); s.puts.push(b);
      if (b.status) s.order.status = b.status;
      for (const x of b.meta_data ?? []) s.order.meta_data = [...s.order.meta_data.filter((y) => y.key !== x.key), x];
      s.order.date_modified_gmt = new Date().toISOString().slice(0, 19);
    }
    send(s.order);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.WOO_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
process.env.WOO_CONSUMER_KEY = "x"; process.env.WOO_CONSUMER_SECRET = "x";

// ── fixtures ──
const stamp = Date.now(), TAG = "@e2e-test.example.invalid";
const rep = await prisma.salesRepresentative.create({ data: { firstName: "Spec", lastName: "Rep", name: "Spec Rep", email: `refund-rep-${stamp}${TAG}`, password: "x", commission: 10 } });
const doc = await prisma.partneringPhysician.create({ data: { firstName: "Spec", lastName: "Doctor", email: `refund-doc-${stamp}${TAG}`, password: "x", isApproved: "APPROVED", addedByRole: "ADMIN", commission: 25, uplineCommission: 10, salesRepId: rep.id } });

const ADDR = { first_name: "T", last_name: "T", company: "", address_1: "1 Main", address_2: "", city: "Dallas", state: "TX", postcode: "75001", country: "US", phone: "" };
type In = { qty?: number; amount: number };
let nextId = 900000000 + (stamp % 1000000) * 50;
async function run(tag: string, products: { price: number; qty: number; off?: number }[], shipping: number, refunds: { lines?: Record<number, In>; ship?: number; typed?: number }[]) {
  const id = nextId; nextId += 50;
  const lines: Line[] = products.map((p, i) => ({ id: id + 1 + i, product_id: 7000 + i, variation_id: 0, quantity: p.qty, total: (p.price * p.qty - (p.off ?? 0)).toFixed(2), total_tax: "0.00" }));
  const subtotal = products.reduce((t, p) => t + p.price * p.qty, 0);
  const order = await prisma.order.create({ data: {
    orderNumber: `REFSPEC-${stamp}-${tag}`, wooOrderId: id, physicianId: doc.id, salesRepId: rep.id, status: "PROCESSING",
    items: products.map((p, i) => ({ productId: String(7000 + i), variationId: null, title: `P${i}`, variantSize: "", unitPrice: p.price, quantity: p.qty, lineTotal: p.price * p.qty })),
    subtotal, shippingRate: shipping, total: subtotal - products.reduce((t, p) => t + (p.off ?? 0), 0) + shipping, customerEmail: `patient-${tag}-${stamp}${TAG}`,
    physicianCommissionRate: 25, physicianCommissionAmount: subtotal * 0.25, salesRepCommissionRate: 10, salesRepCommissionAmount: subtotal * 0.1,
    physicianCommissionReview: "AWAITING", salesRepCommissionReview: "AWAITING",
  } });
  const s = { order: { id, status: "processing", line_items: lines, refunds: [] as WOrder["refunds"], meta_data: [{ key: "pronuvia_status", value: "PROCESSING" as unknown }], date_modified_gmt: "2026-01-01T00:00:00", billing: ADDR, shipping: ADDR }, refunds: [] as Refund[], puts: [] as Record<string, unknown>[] };
  store.set(id, s);
  const after: string[] = [];
  for (const [n, r] of refunds.entries()) {
    const ls = Object.entries(r.lines ?? {}).map(([i, x]) => ({ product_id: 7000 + Number(i), variation_id: 0, quantity: -(x.qty ?? 0), total: (-x.amount).toFixed(2), total_tax: "0.00", meta_data: [{ key: "_refunded_item_id", value: String(lines[Number(i)].id) }] }));
    const amount = Object.values(r.lines ?? {}).reduce((t, x) => t + x.amount, 0) + (r.ship ?? 0) + (r.typed ?? 0);
    const rid = id + 20 + n;
    s.refunds.push({ id: rid, amount: amount.toFixed(2), reason: "", refunded_payment: false, line_items: ls, shipping_lines: r.ship ? [{ total: (-r.ship).toFixed(2), total_tax: "0.00" }] : [], fee_lines: [], meta_data: [] });
    s.order.refunds.unshift({ id: rid, reason: "", total: (-amount).toFixed(2) });   // newest first, as WooCommerce
    await refreshOrderFromWoo({ id: order.id });
    after.push((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } })).status);
  }
  await refreshOrderFromWoo({ id: order.id });   // seen again: nothing more
  const o = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
  const emails = (await prisma.emailLog.findMany({ where: { recipientEmail: order.customerEmail! }, orderBy: { createdAt: "asc" } })).map((e) => e.subject);
  return { status: o.status, after, woo: s.order.status, meta: s.order.meta_data.find((m) => m.key === "pronuvia_status")?.value, returned: o.returnedTotal,
    doctorLeft: Math.round((o.physicianCommissionAmount - (o.physicianClawback ?? 0)) * 100) / 100, repLeft: Math.round((o.salesRepCommissionAmount - (o.salesRepClawback ?? 0)) * 100) / 100,
    records: await prisma.orderRefund.count({ where: { orderId: order.id } }), emails };
}
type R = Awaited<ReturnType<typeof run>>;
const isFull = (r: R, returned: number, n = 1) => r.status === "REFUNDED" && r.woo === "refunded" && r.meta === "REFUNDED" && r.returned === returned && r.doctorLeft === 0 && r.repLeft === 0 && r.records === n && r.emails.length === n && /Order Refunded/.test(r.emails.at(-1)!);
const isPart = (r: R, returned: number, doctorLeft: number, n = 1) => r.status === "PROCESSING" && r.woo === "processing" && r.returned === returned && r.doctorLeft === doctorLeft && r.records === n && r.emails.length === n && r.emails.every((e) => /Order Partially Refunded/.test(e));

try {
  const P = [{ price: 210, qty: 1 }];
  const cases: [string, Promise<R>, (r: R) => boolean][] = [
    ["#13764: amount only (quantity 0), $19.12 shipping kept → Refunded", run("a", P, 19.12, [{ lines: { 0: { amount: 210 } } }]), (r) => isFull(r, 210)],
    ["#13762: quantity 1 and amount → Refunded (as before)", run("b", P, 6.99, [{ lines: { 0: { qty: 1, amount: 210 } } }]), (r) => isFull(r, 210)],
    ["part of the amount ($100 of $210) → Partially refunded, commission 110/210", run("c", P, 6.99, [{ lines: { 0: { amount: 100 } } }]), (r) => isPart(r, 100, 27.5)],
    ["one cent short → Partially refunded", run("d", P, 6.99, [{ lines: { 0: { amount: 209.99 } } }]), (r) => r.status === "PROCESSING" && r.woo === "processing"],
    ["amount in two refunds ($100 + $110) → Refunded after the second", run("e", P, 6.99, [{ lines: { 0: { amount: 100 } } }, { lines: { 0: { amount: 110 } } }]), (r) => isFull(r, 210, 2) && r.after.join() === "PROCESSING,REFUNDED" && /Partially/.test(r.emails[0])],
    ["two products, one by amount → Partially refunded", run("f", [...P, { price: 90, qty: 2 }], 5, [{ lines: { 0: { amount: 210 } } }]), (r) => r.status === "PROCESSING" && r.woo === "processing" && r.returned === 210],
    ["two products, one by quantity, one by amount → Refunded", run("g", [...P, { price: 90, qty: 2 }], 5, [{ lines: { 0: { qty: 1, amount: 210 }, 1: { amount: 180 } } }]), (r) => isFull(r, 390)],
    ["two products, by amount then by quantity → Refunded", run("h", [...P, { price: 90, qty: 2 }], 5, [{ lines: { 0: { amount: 210 } } }, { lines: { 1: { qty: 2, amount: 180 } } }]), (r) => isFull(r, 390, 2)],
    ["only the shipping refunded, larger than the product → not Refunded", run("i", [{ price: 10, qty: 1 }], 30, [{ ship: 30 }]), (r) => r.status === "PROCESSING" && r.woo === "processing"],
    ["coupon order ($20 off): the paid amount back → Refunded", run("j", [{ price: 210, qty: 1, off: 20 }], 6.99, [{ lines: { 0: { amount: 190 } } }]), (r) => isFull(r, 190)],
    ["amount and shipping together (everything) → Refunded", run("k", P, 6.99, [{ lines: { 0: { amount: 210 } }, ship: 6.99 }]), (r) => isFull(r, 216.99)],
    ["amount typed without a product, all $210 → Refunded", run("l", P, 6.99, [{ typed: 210 }]), (r) => isFull(r, 210)],
  ];
  for (const [name, p, ok] of cases) { const r = await p; check(name, ok(r), r); }
  check("no product lines → never all refunded", !allProductsRefunded([], []));
} finally {
  const orders = await prisma.order.findMany({ where: { physicianId: doc.id }, select: { id: true, orderNumber: true } });
  const ids = orders.map((o) => o.id);
  await prisma.emailLog.deleteMany({ where: { relatedId: { in: orders.map((o) => o.orderNumber) } } });
  await prisma.commissionEvent.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.commissionLine.deleteMany({ where: { userId: { in: [doc.id, rep.id] } } });
  await prisma.withdrawRequest.deleteMany({ where: { userId: { in: [doc.id, rep.id] } } });
  await prisma.orderRefund.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.order.deleteMany({ where: { id: { in: ids } } });
  await prisma.partneringPhysician.delete({ where: { id: doc.id } });
  await prisma.salesRepresentative.delete({ where: { id: rep.id } });
  check("test data removed", (await prisma.order.count({ where: { orderNumber: { startsWith: "REFSPEC-" } } })) === 0);
  server.close();
}
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
