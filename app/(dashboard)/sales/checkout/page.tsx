import { requireSalesRep } from "@/lib/auth/dal";
import { prisma } from "@/lib/db/prisma";
import { CheckoutClient } from "@/components/sales/checkout-client";

export const metadata = { title: "Checkout – Pronuvia" };

export default async function CheckoutPage() {
  const session = await requireSalesRep();

  const rep = await prisma.salesRepresentative.findUnique({
    where:  { id: session.userId },
    select: { commission: true },
  });

  // The address starts empty every time, as for doctors: the rep usually
  // ships to a patient, a different address each order (only the country is set)
  return (
    <CheckoutClient
      savedShippingAddress=""
      savedBillingAddress=""
      commission={rep?.commission ?? 0}
    />
  );
}
