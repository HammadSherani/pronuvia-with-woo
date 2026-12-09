// One-time, after "Pronuvia Card Refunds" 1.2.0 is active in WP: orders that
// are Refunded on the portal (meta pronuvia_status = REFUNDED, e.g. all products
// refunded with the shipping kept) but not "refunded" in WooCommerce get the
// Woo status "refunded". Reads WooCommerce only (no database). Lists by default;
// changes only with --apply.
//   tsx --conditions=react-server --env-file=.env scripts/woo-refunded-status.mts [--apply]
import { wooFetch } from "@/lib/woo/client";
import { updateWooOrder } from "@/lib/woo/orders";
import { STATUS_META_KEY } from "@/lib/orders/woo-status";

const apply = process.argv.includes("--apply");

// Without 1.2.0, WooCommerce would refund the kept shipping by itself
const st = (await wooFetch<{ active_plugins: { plugin: string; version: string }[] }>("wc/v3/system_status")).data;
const version = st.active_plugins.find((p) => /pronuvia-card-refunds/.test(p.plugin))?.version ?? "";
const [maj, min] = version.split(".").map(Number);
const pluginOk = maj > 1 || (maj === 1 && min >= 2);
console.log(`Pronuvia Card Refunds: ${version || "not active"}`);
if (apply && !pluginOk) { console.error("Needs Pronuvia Card Refunds 1.2.0 or later in WP first: nothing changed."); process.exit(1); }

type O = { id: number; number: string; status: string; total: string; shipping_total: string; refunds: { total: string }[]; meta_data: { key: string; value: unknown }[] };
let n = 0;
for (let page = 1; ; page++) {
  const { data } = await wooFetch<O[]>("wc/v3/orders", {
    query: { status: "processing,on-hold,shipped,completed", per_page: 100, page, _fields: "id,number,status,total,shipping_total,refunds,meta_data" },
    timeoutMs: 60_000,
  });
  for (const o of data) {
    if (o.meta_data.find((m) => m.key === STATUS_META_KEY)?.value !== "REFUNDED") continue;
    const refunded = o.refunds.reduce((t, r) => t + Math.abs(Number(r.total)), 0);
    console.log(`#${o.number} (woo id ${o.id}): ${o.status}, total $${o.total}, refunded $${refunded.toFixed(2)}, shipping $${o.shipping_total} → refunded`);
    if (apply) await updateWooOrder(o.id, { status: "refunded", meta_data: [{ key: STATUS_META_KEY, value: "REFUNDED" }] });
    n++;
  }
  if (data.length < 100) break;
}
console.log(`${n} order(s)${apply ? " set to refunded" : " (list only: run with --apply to change them)"}.`);
process.exit(0);
