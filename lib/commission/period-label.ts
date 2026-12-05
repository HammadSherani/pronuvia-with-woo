// Labels for a payout's months (client and server).

const monthOf = (key: string) => {
  const m = key.match(/^(\d{4})-(\d{2})$/);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15)) : null;
};

/**
 * "December 2026" for one month; "November – December 2026" (or
 * "December 2026 – January 2027") for a payout that spans months, which
 * happens when a deduction is larger than the oldest month it comes off.
 * Null when the key is not a month.
 */
export function payoutPeriodLabel(key: string | null | undefined, fromKey?: string | null): string | null {
  const to = key ? monthOf(key) : null;
  if (!to) return null;
  const full = (d: Date) => d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const from = fromKey && fromKey < key! ? monthOf(fromKey) : null;
  if (!from) return full(to);
  return from.getUTCFullYear() === to.getUTCFullYear()
    ? `${from.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" })} – ${full(to)}`
    : `${full(from)} – ${full(to)}`;
}

export type PayoutDeduction = { orderNumber: string | null; amount: number };

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/**
 * "Commission $90.00 less deductions −$110.75 (order #13754) = −$20.75" for a
 * payout with deductions; null without any.
 */
export function deductionBreakdown(amount: number, deductions: PayoutDeduction[] | undefined): string | null {
  if (!deductions?.length) return null;
  const taken = Math.round(deductions.reduce((s, d) => s + d.amount, 0) * 100) / 100;
  const orders = [...new Set(deductions.map((d) => d.orderNumber).filter(Boolean))].map((n) => `#${n}`).join(", ");
  const gross = Math.round((amount - taken) * 100) / 100;
  return `Commission ${usd(gross)} less deduction${deductions.length > 1 ? "s" : ""} −${usd(-taken)}${orders ? ` (order ${orders})` : ""} = ${usd(amount)}`;
}
