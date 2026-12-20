import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentSession } from "@/lib/auth/dal";
import { Role } from "@/generated/prisma/enums";
import { quoteCheckout } from "@/lib/checkout/quote";
import { LOAD_ERROR, missingCarriers, type CheckoutQuoteResult } from "@/lib/checkout/shipping-rates";
import { WooError } from "@/lib/woo/client";

// WooCommerce asks FedEx and USPS live, for each product: seconds, not milliseconds
export const maxDuration = 60;

const QuoteSchema = z.object({
  items: z.array(z.object({
    productId:   z.string().regex(/^\d+$/),
    variationId: z.number().int().positive().nullable(),
    quantity:    z.number().int().positive().max(10_000),
  })).min(1).max(100),
  address: z.object({
    country:  z.string().length(2),
    state:    z.string().max(50).optional(),
    postcode: z.string().max(20).optional(),
  }),
  couponCode: z.string().max(100).nullable(),
});

const reply = (r: CheckoutQuoteResult, status = 200) => NextResponse.json(r, { status });

/**
 * Shipping options and totals from WooCommerce for the checkout page. Only for
 * showing: the order is priced again on the server when it is placed.
 *
 * A route, not a Server Action: the browser runs Server Actions one after
 * another, so the quote for the final address waited for those of every address
 * typed before it. These requests run on their own and are cancelled when the
 * address changes.
 */
export async function POST(req: Request) {
  const session = await getCurrentSession();
  if (!session) return reply({ ok: false, retry: false, message: "Your session has ended. Please log in again." }, 401);

  const parsed = QuoteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ ok: false, retry: false, message: "Could not calculate shipping for this cart." }, 400);
  const { items, address, couponCode } = parsed.data;

  // Admins only order on behalf of a physician
  const role = session.role === Role.SALES_REP ? "SALES_REP" : "PHYSICIAN";

  try {
    // Asked once: the page asks again by itself when this fails
    const q = await quoteCheckout(items, address, role, { couponCode });
    const missing = missingCarriers(address, q.options);
    if (missing.length) console.warn(`[checkout-quote] no ${missing.join(" / ")} rates for ${address.state} ${address.postcode}`);
    return reply({
      ok: true, missing,
      quote: {
        options:     q.options,
        subtotal:    q.subtotal,
        discount:    q.discount,
        itemTax:     q.itemTax,
        coupon:      q.coupon && { code: q.coupon.code.toUpperCase(), discount: q.coupon.discount },
        couponError: q.couponError,
      },
    });
  } catch (e) {
    // Messages the shopper can act on are shown as they are
    if (e instanceof WooError && (e.code === "woo_invalid_postcode" || e.code === "woo_shipping_no_items")) {
      return reply({ ok: false, retry: false, message: e.message });
    }
    console.error("[checkout-quote]", e);
    return reply({ ok: false, retry: true, message: LOAD_ERROR });
  }
}
