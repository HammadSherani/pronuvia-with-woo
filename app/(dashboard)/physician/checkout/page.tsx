import { requirePhysician } from "@/lib/auth/dal";
import { prisma } from "@/lib/db/prisma";
import { PhysicianCheckoutClient } from "@/components/physician/checkout-client";

export const metadata = { title: "Checkout – Pronuvia" };

export default async function PhysicianCheckoutPage() {
  const session = await requirePhysician();

  const physician = await prisma.partneringPhysician.findUnique({
    where:  { id: session.userId },
    select: { email: true },
  });

  // The address starts empty every time: the doctor usually ships to a
  // patient, a different address each order (only the country is set)
  return (
    <PhysicianCheckoutClient
      physicianEmail={physician?.email ?? session.email ?? ""}
      initialAddress={{ country: "US" }}
    />
  );
}
