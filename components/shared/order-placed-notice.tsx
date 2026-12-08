"use client";

import { useEffect } from "react";

/**
 * Shown on the checkout page right after the order is placed: only a loader,
 * while the invoice (or order) opens. Without it the emptied cart showed
 * "Nothing to checkout" for a few seconds, as if the order had failed.
 *
 * It opens the page with a full page load, not router.push: a client-side
 * navigation right after the order's server action could be lost, and the
 * page then stayed here (order #13758). replace() keeps the emptied checkout
 * out of the Back button.
 */
export function OrderPlacedNotice({ orderNumber, href }: { orderNumber: string; href: string }) {
  useEffect(() => {
    window.location.replace(href);
  }, [href]);

  return (
    <div className="flex items-center justify-center py-32" role="status" aria-live="polite">
      <span className="w-10 h-10 border-[3px] border-gray-200 border-t-[#3DBFA4] rounded-full animate-spin" aria-hidden />
      <span className="sr-only">Order #{orderNumber} placed. Opening it…</span>
    </div>
  );
}
