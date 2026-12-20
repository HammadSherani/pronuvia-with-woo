import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { Role } from "@/generated/prisma/enums";
import { startCardPayment } from "@/lib/checkout/card-payment";

// Prices the order in WooCommerce, which asks the carriers live
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || session.role !== Role.PHYSICIAN) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return startCardPayment({
    body:     await req.json().catch(() => null),
    role:     "PHYSICIAN",
    userId:   session.userId,
    metadata: { physicianId: session.userId },
  });
}
