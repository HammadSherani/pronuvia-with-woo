"use client";

import { useEffect, useState } from "react";
import { LOAD_ERROR, rateAddressMissing, type CheckoutQuoteResult, type CheckoutQuoteView } from "@/lib/checkout/shipping-rates";
import type { ShippingOption } from "@/lib/woo/store-cart";

type QuoteItem = { productId: string; variationId?: number | null; quantity: number };
type QuoteAddress = { country: string; state: string; zip: string };

// Woo zones match on country, state and postcode only, so other address
// fields don't trigger a new quote. Typing a postcode is debounced.
const DEBOUNCE_MS = 400;
// Asked again by itself when it fails or a carrier did not answer
const RETRY_MS = [1_500, 4_000];
// No more automatic rounds after this long: the shopper gets "Try again"
const GIVE_UP_MS = 60_000;

// waiting: still asking for the missing carriers while the others can be used
type Quote = { key: string; view: CheckoutQuoteView | null; error: string; missing: string[]; waiting: boolean };

const round2 = (n: number) => Math.round(n * 100) / 100;

async function fetchQuote(body: unknown, signal: AbortSignal): Promise<CheckoutQuoteResult> {
  try {
    const res = await fetch("/api/checkout/quote", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
    return await res.json() as CheckoutQuoteResult;
  } catch {
    // No connection, or an error page instead of an answer
    return { ok: false, retry: true, message: LOAD_ERROR };
  }
}

/**
 * Shipping options, coupon and totals from WooCommerce for the checkout page.
 * The order is priced again on the server when it is placed; these numbers are
 * what the shopper sees, and the server checks it charges the same total.
 */
export function useCheckoutQuote(items: QuoteItem[], address: QuoteAddress) {
  const [attempt,     setAttempt]     = useState(0);
  // "Try again" for missing carriers: asks again without hiding the options
  const [more,        setMore]        = useState(0);
  const [couponCode,  setCouponCode]  = useState<string | null>(null);
  const [couponError, setCouponError] = useState("");
  // Results and the picked option are tagged with the request they belong to,
  // so a changed address, cart or coupon never shows the previous answer.
  const [quote,  setQuote]  = useState<Quote | null>(null);
  const [picked, setPicked] = useState<{ key: string; id: string } | null>(null);

  const { country, state, zip } = address;
  const needs = rateAddressMissing(address);
  const ready = !needs;
  const lines = items.map((i) => ({ productId: i.productId, variationId: i.variationId ?? null, quantity: i.quantity }));
  const key = JSON.stringify([country, state, zip.trim(), lines, couponCode, attempt]);

  useEffect(() => {
    if (!ready) return;
    const [c, st, postcode, quoteItems, code, n] = JSON.parse(key) as [string, string, string, typeof lines, string | null, number];
    if (!quoteItems.length) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    const body = { items: quoteItems, address: { country: c, state: st || undefined, postcode: postcode || undefined }, couponCode: code };

    const ask = async (round: number) => {
      const res = await fetchQuote(body, abort.signal);
      if (abort.signal.aborted) return;
      const again = round < RETRY_MS.length && Date.now() - started < GIVE_UP_MS;
      const next  = () => { timer = setTimeout(() => ask(round + 1), RETRY_MS[round]); };

      if (!res.ok) {
        const retry = res.retry && again;
        // Options already on screen stay when a later round fails
        setQuote((q) => q?.key === key && q.view ? { ...q, waiting: retry }
          : retry ? q
          : { key, view: null, error: res.message, missing: [], waiting: false });
        if (retry) next();
        return;
      }
      // A refused coupon is dropped; Woo priced the cart without it, so
      // this answer is also the one for "no coupon"
      let forKey = key;
      if (code && res.quote.couponError) {
        forKey = JSON.stringify([c, st, postcode, quoteItems, null, n]);
        setCouponError(res.quote.couponError);
        setCouponCode(null);
      }
      const waiting = res.missing.length > 0 && again;
      setQuote((q) => {
        // A later round never takes away an option that was already offered
        const had = q?.key === forKey ? q.view?.options ?? [] : [];
        return had.length > res.quote.options.length && q
          ? { ...q, waiting }
          : { key: forKey, view: res.quote, error: "", missing: res.missing, waiting };
      });
      if (waiting) next();
    };
    timer = setTimeout(() => ask(0), DEBOUNCE_MS);

    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [key, ready, more]);

  const current  = ready && quote?.key === key ? quote : null;
  const view     = current?.view ?? null;
  const options  = view?.options ?? [];
  const selected = options.find((o) => picked?.key === key && o.id === picked.id) ?? options[0] ?? null;

  const totals = view && selected ? {
    subtotal: view.subtotal,
    discount: view.discount,
    tax:      round2(view.itemTax + selected.tax),
    total:    round2(view.subtotal - view.discount + view.itemTax + selected.cost + selected.tax),
  } : null;

  return {
    options,
    selected,
    setSelected: (o: ShippingOption) => setPicked({ key, id: o.id }),
    // What the address still needs before rates can be shown ("" when nothing)
    needs:       needs ?? "",
    loading:     ready && !current,
    error:       current?.error ?? "",
    retry:       () => setAttempt((n) => n + 1),
    // Carriers without an answer (the other options can be used meanwhile)
    missing:     current?.missing ?? [],
    waiting:     !!current?.waiting,
    retryMissing: () => {
      setQuote((q) => (q ? { ...q, waiting: true } : q));
      setMore((n) => n + 1);
    },
    totals,
    coupon:        view?.coupon ?? null,
    couponError,
    couponPending: !!couponCode && !current,
    applyCoupon:   (code: string) => { setCouponError(""); setCouponCode(code.trim() || null); },
    removeCoupon:  () => { setCouponError(""); setCouponCode(null); },
  };
}

/** Builds the `checkout` payload the server prices the order from. */
export function checkoutSubmission(opts: {
  items:           { productId: string; variationId?: number | null; quantity: number; productTitle: string; variantSize: string }[];
  shippingAddress: string;
  billingAddress?: string;
  shippingRateId:  string;
  couponCode:      string | null;
  notes?:          string;
  customerEmail?:  string;
  customerPhone?:  string;
  expectedTotal:   number;
}) {
  return {
    ...opts,
    items: opts.items.map((i) => ({
      productId:   i.productId,
      variationId: i.variationId ?? null,
      quantity:    i.quantity,
      title:       i.productTitle,
      variantSize: i.variantSize,
    })),
  };
}

export type CheckoutPayload = ReturnType<typeof checkoutSubmission>;
