import { pendingCommissionByUser } from "@/lib/commission/lines";
import { requireAdmin } from "@/lib/auth/dal";
import { prisma } from "@/lib/db/prisma";
import { PhysiciansPageClient } from "@/components/admin/physicians-page-client";

export const metadata = { title: "Practitioners – Pronuvia Admin" };

export default async function PhysiciansPage() {
  await requireAdmin();

  const [physicians, total] = await Promise.all([
    prisma.partneringPhysician.findMany({
      select: {
        id: true, isApproved: true,
        firstName: true, lastName: true, email: true, loginId: true,
        nameOfPractice: true, phone: true, mobilePhone: true, officeContactNumber: true, fax: true,
        addressOne: true, addressTwo: true, city: true, state: true, zipCode: true, country: true,
        license: true, aictherapy: true, websiteLink: true,
        fieldsOfSpeciality: true, yearsInPractice: true,
        credential: true, patientsPerMonth: true,
        commission: true, uplineCommission: true,
        walletBalance: true, ordersCount: true,
        addedByRole: true, salesRepId: true,
        salesRep: { select: { id: true, name: true, firstName: true, lastName: true, email: true, commission: true } },
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.partneringPhysician.count(),
  ]);

  // "Commission to pay": approved commission not paid yet (there is no wallet any more)
  const toPay = await pendingCommissionByUser("PHYSICIAN");
  const rows = physicians.map((p) => ({ ...p, walletBalance: toPay.get(p.id) ?? 0 }));

  return (
    <PhysiciansPageClient physicians={rows} total={total} />
  );
}
