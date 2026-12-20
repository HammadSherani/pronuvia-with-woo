// Shared by the checkout page and the server: when shipping rates can be asked
// for, and which live rates a US address should get. FedEx and USPS rates are
// asked live by WooCommerce; when one of them does not answer, WooCommerce just
// leaves its options out, so a short list can mean "ask again".

import type { ShippingOption } from "@/lib/woo/store-cart";

export type CheckoutQuoteView = {
  options:     ShippingOption[];
  subtotal:    number;
  discount:    number;
  itemTax:     number;
  coupon:      { code: string; discount: number } | null;
  couponError: string | null;
};

/** retry: the same request can work when asked again (WooCommerce slow or down) */
export type CheckoutQuoteResult =
  | { ok: true;  quote: CheckoutQuoteView; missing: string[] }
  | { ok: false; message: string; retry: boolean };

export const LOAD_ERROR = "Shipping rates could not be loaded right now. Please try again.";

// Military mail: USPS only
const NO_FEDEX = new Set(["AA", "AE", "AP"]);

/** What is still needed before rates can be asked for, or null when ready. */
export function rateAddressMissing(a: { country: string; state?: string; zip?: string }): string | null {
  const zip = (a.zip ?? "").trim();
  if (!a.country) return "Enter the address to see shipping options.";
  if (a.country === "US") {
    if (!a.state) return "Select the state to see shipping options.";
    if (!/^\d{5}(-?\d{4})?$/.test(zip)) return "Enter the full ZIP code to see shipping options.";
  }
  if (a.country === "CA") {
    if (!a.state) return "Select the province to see shipping options.";
    if (!/^[a-z]\d[a-z][ -]?\d[a-z]\d$/i.test(zip)) return "Enter the full postal code to see shipping options.";
  }
  return null;
}

/** The live carriers that should have answered for this address but did not. */
export function missingCarriers(a: { country: string; state?: string }, options: ShippingOption[]): string[] {
  if (a.country !== "US" || options.length === 0) return [];
  const has = (re: RegExp) => options.some((o) => re.test(o.method) || re.test(o.label));
  return [
    ...(has(/usps/i) ? [] : ["USPS"]),
    ...(has(/fedex/i) || NO_FEDEX.has(a.state ?? "") ? [] : ["FedEx"]),
  ];
}
