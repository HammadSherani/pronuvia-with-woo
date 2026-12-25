import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { ApprovalStatus } from "@/generated/prisma/enums";
import { sendMail } from "@/lib/email/mailer";
import { salesRepDoctorApprovedEmail } from "@/lib/email/templates";
import { wooFetch, WooError } from "./client";
import { getOrCreateWooCustomer, logResult, scheduleWooCustomerSync, syncWooCustomer } from "./customers";

// Doctors are the same here and in WordPress (WP plugin "Pronuvia
// Applications"), so the client's Speed to Lead keeps working there:
//   here → WordPress: a new application appears in Account Manager → New
//     Applications; a rate, rep or approval changed here is changed there.
//   WordPress → here: the password, referral code (= the Medical Rep's WP
//     account), commission rates and "Enable Account" set there are used here.
// Only changes travel, and the last change wins. On when WP_APPLICATIONS_KEY
// is set (at least 32 characters, the same as PRONUVIA_APPLICATIONS_KEY in
// wp-config.php); without it nothing here does anything.

const NOT_SENT = "Not in WordPress yet: ";
const FROM_WP  = "From WordPress: ";

function syncKey(): string | null {
  const key = process.env.WP_APPLICATIONS_KEY?.trim() ?? "";
  return key.length >= 32 ? key : null;
}

/**
 * True while doctors are kept the same as in WordPress. Then Speed to Lead
 * (Make) sends the approval emails and the password, so this site sends no
 * approval email of its own to the doctor.
 */
export function doctorSyncOn(): boolean {
  return syncKey() !== null;
}

export type WpField = "commission" | "uplineCommission" | "rep" | "password" | "approval";

const STAMP = {
  commission:       "wpCommissionAt",
  uplineCommission: "wpUplineAt",
  rep:              "wpRepAt",
  password:         "wpPasswordAt",
  approval:         "wpApprovalAt",
} as const satisfies Record<WpField, string>;

/**
 * Goes into the `data` of a change made here: notes when it changed, and that
 * WordPress must hear about it. A password is only noted: it is not sent.
 */
export function wpStamp(...changed: (WpField | "new")[]): Partial<Record<(typeof STAMP)[WpField] | "wpPushNeededAt", Date>> {
  if (!syncKey() || changed.length === 0) return {};
  const now = new Date();
  const data: ReturnType<typeof wpStamp> = {};
  for (const f of changed) if (f !== "new") data[STAMP[f]] = now;
  if (changed.some((f) => f !== "password")) data.wpPushNeededAt = now;
  return data;
}

// ── Here → WordPress ─────────────────────────────────────────────────────────

type Managed = { value: number | null; at: number | null };

/**
 * The rates and rep WordPress should take. A waiting application whose rates
 * and rep were never set here (a sign-up) sends none: it must reach New
 * Applications with no commission and no Referral Code, for Speed to Lead or
 * the team to fill in. A value set here (an admin or rep form) always goes.
 */
function managedFields(
  p: { isApproved: ApprovalStatus; commission: number; uplineCommission: number; wpCommissionAt: Date | null; wpUplineAt: Date | null; wpRepAt: Date | null },
  repWpId: number | null,
): Partial<Record<"commission" | "uplineCommission" | "rep", Managed>> {
  const all = {
    commission:       { value: p.commission,       at: p.wpCommissionAt?.getTime() ?? null },
    uplineCommission: { value: p.uplineCommission, at: p.wpUplineAt?.getTime() ?? null },
    rep:              { value: repWpId,            at: p.wpRepAt?.getTime() ?? null },
  };
  if (p.isApproved === ApprovalStatus.APPROVED) return all;
  return Object.fromEntries(Object.entries(all).filter(([, m]) => m.at !== null));
}

const yesNo = (v: boolean | null) => (v == null ? "" : v ? "yes" : "no");

/** Sends the doctor to WordPress if a change is waiting. Never throws; a failure is tried again by the cron. */
export async function pushDoctorToWp(id: string): Promise<"sent" | "nothing" | "failed"> {
  const key = syncKey();
  if (!key) return "nothing";
  const p = await prisma.partneringPhysician.findUnique({ where: { id } });
  if (!p?.wpPushNeededAt) return "nothing";

  try {
    const repWpId = p.salesRepId ? await getOrCreateWooCustomer("SALES_REP", p.salesRepId) : null;
    if (p.salesRepId && !repWpId) throw new WooError("the Medical Rep has no WordPress account yet", 0, "no_rep_account");

    const asked = !!p.consentAt;
    const body = {
      pronuviaId: p.id,
      wpUserId:   p.wooCustomerId,
      email:      p.email,
      username:   p.loginId ?? "",
      firstName:  p.firstName,
      lastName:   p.lastName,
      approved:   p.isApproved === ApprovalStatus.APPROVED,
      // Set when approved here since the sync was on: only then does WordPress
      // tell Make (Speed to Lead) the doctor was enabled
      approvedAt: p.isApproved === ApprovalStatus.APPROVED ? p.wpApprovalAt?.getTime() ?? null : null,
      fields: {
        "license-number":  p.license,
        "user_url":        p.websiteLink,
        "address":         p.addressOne,
        "address2":        p.addressTwo,
        "city":            p.city,
        "state":           p.state,
        "country":         p.country,
        "zip":             p.zipCode,
        "phone_number":    p.phone,
        "office_contact":  p.officeContactNumber,
        "fax":             p.fax,
        "practice-name":   p.nameOfPractice,
        "years-practice":  p.yearsInPractice,
        "field-specialty": p.fieldsOfSpeciality.join(", "),
        "question":        p.aictherapy,
        "pnv_mobile_phone":         p.mobilePhone,
        "pnv_credential":           p.credential,
        "pnv_patients_per_month":   p.patientsPerMonth,
        "pnv_consent_professional": asked ? yesNo(p.consentProfessional) : "",
        "pnv_consent_account":      asked ? yesNo(p.consentAccountMessages) : "",
        "pnv_consent_marketing":    asked ? yesNo(p.consentMarketing) : "",
        "pnv_consent_date":         p.consentAt?.toISOString() ?? "",
      },
      managed: managedFields(p, repWpId),
    };
    const send = () => wooFetch<{ wpUserId: number; created: boolean }>("pronuvia/v1/doctors", {
      method: "POST", body, anonymous: true, headers: { "X-Pronuvia-Applications-Key": key },
    });
    // Safe to repeat: WordPress finds the account it has just made
    const { data } = await send().catch(async (e) => {
      if (!(e instanceof WooError) || (e.status !== 0 && e.status < 500)) throw e;
      await new Promise((r) => setTimeout(r, 1500));
      return send();
    });

    if (p.wooCustomerId !== data.wpUserId) {
      await prisma.partneringPhysician.update({ where: { id }, data: { wooCustomerId: data.wpUserId } });
    }
    // A change made while this was being sent keeps its own, newer time
    await prisma.partneringPhysician.updateMany({ where: { id, wpPushNeededAt: p.wpPushNeededAt }, data: { wpPushNeededAt: null } });
    if (p.wpSyncNote?.startsWith(NOT_SENT)) await prisma.partneringPhysician.update({ where: { id }, data: { wpSyncNote: null } });
    console.log(`[doctor-sync] ${id} sent to WordPress #${data.wpUserId}${data.created ? " (created)" : ""}`);
    return "sent";
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error(`[doctor-sync] ${id} not sent to WordPress:`, why);
    // The email belongs to someone else there: trying again can't help, the admin must look
    const taken = e instanceof WooError && e.status === 409;
    await prisma.partneringPhysician.updateMany({
      where: { id, wpPushNeededAt: p.wpPushNeededAt },
      data:  { wpSyncNote: NOT_SENT + why, ...(taken && { wpPushNeededAt: null }) },
    }).catch(() => {});
    return "failed";
  }
}

/** Sends a waiting change after the response, so saving never waits on WordPress. */
export function scheduleDoctorPush(id: string) {
  if (syncKey()) after(() => pushDoctorToWp(id));
}

/** The doctor's WooCommerce customer (name, email, addresses), then a waiting change: one after the other, so only one of them makes the account. */
export function scheduleDoctorSync(id: string) {
  if (!syncKey()) return scheduleWooCustomerSync("PHYSICIAN", id);
  after(async () => {
    logResult(await syncWooCustomer("PHYSICIAN", id));
    await pushDoctorToWp(id);
  });
}

/** Cron: doctors WordPress has not heard about yet, then WordPress sends what we have not heard. */
export async function retryDoctorSync() {
  const key = syncKey();
  if (!key) return null;
  const waiting = await prisma.partneringPhysician.findMany({
    where: { wpPushNeededAt: { gt: new Date(0) } }, select: { id: true }, orderBy: { wpPushNeededAt: "asc" }, take: 25,
  });
  let sent = 0;
  for (const { id } of waiting) if ((await pushDoctorToWp(id)) === "sent") sent++;
  const { data: fromWordPress } = await wooFetch<{ sent: number; waiting: number }>("pronuvia/v1/doctors/flush", {
    method: "POST", body: {}, anonymous: true, headers: { "X-Pronuvia-Applications-Key": key },
  });
  return { toWordPress: { sent, waiting: waiting.length - sent }, fromWordPress };
}

// ── WordPress → here ─────────────────────────────────────────────────────────

const MAX_AGE_MS = 5 * 60_000;

/** The request is from our WordPress: signed with the key, a few minutes old at most. */
export function doctorEventSigned(raw: string, timestamp: string | null, signature: string | null): boolean {
  const key = syncKey();
  if (!key || !timestamp || !signature) return false;
  if (!(Math.abs(Date.now() - Number(timestamp)) <= MAX_AGE_MS)) return false;
  const given    = Buffer.from(signature);
  const expected = Buffer.from(createHmac("sha256", key).update(`${timestamp}.${raw}`).digest("hex"));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const at = z.number().int().positive();
export const DoctorEventSchema = z.object({
  wpUserId:   z.number().int().positive(),
  pronuviaId: z.string(),
  email:      z.string(),
  changes: z.object({
    commission:       z.object({ at, value: z.string() }).optional(),
    uplineCommission: z.object({ at, value: z.string() }).optional(),
    rep:              z.object({ at, wpUserId: z.number().int().positive().nullable(), isRep: z.boolean() }).optional(),
    password:         z.object({ at, hash: z.string() }).optional(),
    approval:         z.object({ at }).optional(),
  }),
});
export type DoctorEvent = z.infer<typeof DoctorEventSchema>;

// The forms verifyPassword can check
const WP_HASH = /^(\$wp\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}|\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}|\$[PH]\$[./A-Za-z0-9]{31})$/;

function percent(value: string): number | null {
  const n = Number(value.trim() || "0");
  return n >= 0 && n <= 100 ? n : null;
}

async function findDoctor(e: DoctorEvent) {
  const select = { id: true, wooCustomerId: true } as const;
  const known = /^[a-f0-9]{24}$/i.test(e.pronuviaId)
    ? await prisma.partneringPhysician.findUnique({ where: { id: e.pronuviaId }, select })
    : null;
  const doctor = known
    ?? await prisma.partneringPhysician.findFirst({ where: { wooCustomerId: e.wpUserId }, select })
    ?? await prisma.partneringPhysician.findFirst({ where: { email: { in: [e.email, e.email.toLowerCase()] } }, select });
  // Linked to another WordPress account: not this one's changes to make
  return doctor && (doctor.wooCustomerId == null || doctor.wooCustomerId === e.wpUserId) ? doctor : null;
}

/** Uses the changes made to a doctor in WordPress. Safe to repeat. */
export async function applyDoctorEvent(e: DoctorEvent): Promise<{ result: "applied" | "ignored"; problems: string[] }> {
  const doctor = await findDoctor(e);
  if (!doctor) return { result: "ignored", problems: [] };   // not one of ours
  const { id } = doctor;
  if (doctor.wooCustomerId == null) {
    await prisma.partneringPhysician.update({ where: { id }, data: { wooCustomerId: e.wpUserId } });
  }

  const problems: string[] = [];
  /** Saves only if nothing newer was saved for that field, here or from WordPress. */
  const save = async (field: WpField, ms: number, data: object) => {
    const when = new Date(Math.min(ms, Date.now()));
    const col  = STAMP[field];
    const { count } = await prisma.partneringPhysician.updateMany({
      where: { id, OR: [{ [col]: { isSet: false } }, { [col]: null }, { [col]: { lt: when } }] },
      data:  { ...data, [col]: when },
    });
    return count > 0;
  };
  const { rep, commission, uplineCommission, password, approval } = e.changes;

  if (rep) {
    // A referral code that is not a Medical Rep's is the company's: no rep
    const salesRep = rep.isRep && rep.wpUserId
      ? await prisma.salesRepresentative.findFirst({ where: { wooCustomerId: rep.wpUserId }, select: { id: true } })
      : null;
    if (rep.isRep && !salesRep) problems.push(`the referral code REF_${rep.wpUserId}_K is a Medical Rep who is not on this site. Choose the Medical Rep here.`);
    else await save("rep", rep.at, { salesRepId: salesRep?.id ?? null });
  }
  for (const [field, change] of [["commission", commission], ["uplineCommission", uplineCommission]] as const) {
    if (!change) continue;
    const value = percent(change.value);
    if (value === null) problems.push(`the ${field === "commission" ? "doctor" : "Medical Rep"} commission "${change.value.slice(0, 20)}" is not between 0 and 100. It was not used.`);
    else await save(field, change.at, { [field]: value });
  }
  if (password) {
    if (WP_HASH.test(password.hash)) {
      await save("password", password.at, { password: password.hash, hasCustomPassword: true, passwordResetToken: null, passwordResetExpiry: null });
    } else problems.push("the password is saved in a form this site can't read. Set it here.");
  }
  if (approval) await approveFromWp(id, approval.at, save);

  if (problems.length) {
    await prisma.partneringPhysician.update({ where: { id }, data: { wpSyncNote: FROM_WP + problems.join(" ") } });
  } else if (rep || commission || uplineCommission || password) {
    await prisma.partneringPhysician.updateMany({ where: { id, wpSyncNote: { startsWith: FROM_WP } }, data: { wpSyncNote: null } });
  }
  return { result: "applied", problems };
}

/**
 * "Enable Account" in WordPress. The doctor gets no email from here: WordPress
 * and Speed to Lead send theirs. The Medical Rep is told, as for an approval here.
 */
async function approveFromWp(id: string, ms: number, save: (f: WpField, ms: number, data: object) => Promise<boolean>) {
  const before = await prisma.partneringPhysician.findUnique({
    where:  { id },
    select: { isApproved: true, firstName: true, lastName: true, salesRep: { select: { email: true } } },
  });
  if (!before || before.isApproved === ApprovalStatus.APPROVED) return;
  if (!await save("approval", ms, { isApproved: ApprovalStatus.APPROVED })) return;
  scheduleDoctorSync(id);
  if (before.salesRep?.email) {
    const { subject, html } = salesRepDoctorApprovedEmail({ doctorFirstName: before.firstName, doctorLastName: before.lastName });
    await sendMail({ to: before.salesRep.email, subject, html })
      .catch((err) => console.error("[email] salesRepDoctorApprovedEmail failed:", err));
  }
}
