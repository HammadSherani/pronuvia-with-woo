import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth/dal";
import { prisma } from "@/lib/db/prisma";
import { ApprovalStatus } from "@/generated/prisma/enums";
import { BehalfCheckoutClient } from "@/components/admin/order-behalf-checkout-client";

export const metadata = { title: "Checkout on Behalf – Pronuvia Admin" };

type Props = { params: Promise<{ physicianId: string }> };

export default async function BehalfCheckoutPage({ params }: Props) {
  await requireAdmin();
  const { physicianId } = await params;

  const physician = await prisma.partneringPhysician.findUnique({
    where:  { id: physicianId, isApproved: ApprovalStatus.APPROVED },
    select: { id: true, firstName: true, lastName: true, email: true },
  });
  if (!physician) notFound();

  // The address starts empty: orders usually ship to a patient, a different
  // address each time (only the country is set)
  const initialAddress = { country: "US" };

  return (
    <BehalfCheckoutClient
      physicianId={physicianId}
      physicianName={` ${physician.firstName} ${physician.lastName}`}
      physicianEmail={physician.email}
      initialAddress={initialAddress}
    />
  );
}
