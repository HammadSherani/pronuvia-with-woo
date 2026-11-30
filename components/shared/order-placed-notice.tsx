import Link from "next/link";

/**
 * Shown on the checkout page right after the order is placed, while the next
 * page (invoice / orders) loads. Without it the emptied cart showed "Nothing
 * to checkout" for a few seconds, as if the order had failed.
 */
export function OrderPlacedNotice({ orderNumber, href, linkLabel = "View order" }: { orderNumber: string; href: string; linkLabel?: string }) {
  return (
    <div className="max-w-lg mx-auto text-center py-24" role="status" aria-live="polite">
      <div className="w-12 h-12 rounded-full bg-emerald-50 flex items-center justify-center mx-auto mb-4">
        <svg className="w-6 h-6 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      <p className="text-lg font-semibold text-gray-800 mb-1">Order #{orderNumber} placed</p>
      <p className="text-sm text-gray-500 mb-6 flex items-center justify-center gap-2">
        <span className="w-3.5 h-3.5 border-2 border-gray-200 border-t-[#3DBFA4] rounded-full animate-spin" />
        Opening it now…
      </p>
      <Link href={href} className="text-sm font-medium text-[#3DBFA4] hover:underline">{linkLabel}</Link>
    </div>
  );
}
