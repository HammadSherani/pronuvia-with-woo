import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { applyDoctorEvent, DoctorEventSchema, doctorEventSigned } from "@/lib/woo/doctor-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Changes made to a doctor in WordPress (password, referral code, commission
// rates, Enable Account), sent by the WP plugin "Pronuvia Applications".
// Anything but a 200 makes WordPress send them again later.
export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!doctorEventSigned(raw, req.headers.get("x-pronuvia-timestamp"), req.headers.get("x-pronuvia-signature"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let json: unknown;
  try { json = JSON.parse(raw); } catch { return NextResponse.json({ error: "Invalid body" }, { status: 400 }); }
  const event = DoctorEventSchema.safeParse(json);
  if (!event.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });

  const done = await applyDoctorEvent(event.data);
  revalidatePath("/admin/approvals");
  revalidatePath("/admin/physicians");
  return NextResponse.json(done);
}
