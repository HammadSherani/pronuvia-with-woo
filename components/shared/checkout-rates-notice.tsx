"use client";

import type { useCheckoutQuote } from "@/lib/checkout/use-checkout-quote";

/** Above "Place Order": why the order can't be placed yet, as far as shipping goes. */
export function CheckoutRatesNotice({ quote }: { quote: ReturnType<typeof useCheckoutQuote> }) {
  if (quote.loading) {
    return (
      <div role="status" className="flex items-start gap-2.5 border border-blue-200 bg-blue-50 rounded px-3 py-2.5 text-sm text-blue-800">
        <span className="mt-0.5 w-4 h-4 shrink-0 border-2 border-blue-200 border-t-blue-700 rounded-full animate-spin" />
        <span>Loading shipping rates from the carriers. This can take a few seconds. You can place the order as soon as they appear.</span>
      </div>
    );
  }
  if (quote.error) {
    return (
      <div role="alert" className="flex items-center justify-between gap-3 border border-red-200 bg-red-50 rounded px-3 py-2.5 text-sm text-red-700">
        <span>The order can&apos;t be placed yet: {quote.error}</span>
        <button type="button" onClick={quote.retry} className="shrink-0 font-semibold underline hover:no-underline">Try again</button>
      </div>
    );
  }
  if (quote.needs) return <p className="text-sm text-gray-600">{quote.needs}</p>;
  return null;
}
