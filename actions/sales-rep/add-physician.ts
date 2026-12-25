"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/prisma";
import { requireSalesRep } from "@/lib/auth/dal";
import { z } from "zod";
import { doctorFieldErrors, storedWebsite } from "@/lib/validations/doctor-rules";
import { storedMobilePhone } from "@/lib/validations/mobile-phone";
import { hashPassword } from "@/lib/auth/password";
import { RepAddPhysicianSchema } from "@/lib/validations/physician";
import { LOGIN_ID_REGEX } from "@/lib/validations/login-id";
import { randomBytes } from "node:crypto";
import { Role, ApprovalStatus } from "@/generated/prisma/enums";
import { sendMail }                                              from "@/lib/email/mailer";
import { doctorRegistrationEmail, salesRepDoctorSignupEmail }   from "@/lib/email/templates";
import { isLoginIdTaken } from "@/lib/auth/physician-lookup";
import { wooEmailTaken, wooEmailTakenMessage } from "@/lib/woo/customers";
import { scheduleDoctorPush, wpStamp } from "@/lib/woo/doctor-sync";
import { duplicateKeyField } from "@/lib/db/prisma-errors";
import { bankFieldErrors, normalizeBank, parseBankAccountType, parseBankOwnershipType } from "@/lib/bank/labels";

export type AddPhysicianState = {
  errors?:  Record<string, string[]>;
  message?: string;
  success?: boolean;
  values?:  Record<string, string>;
} | undefined;

export async function salesRepAddPhysician(
  _state: AddPhysicianState,
  formData: FormData
): Promise<AddPhysicianState> {
  const session = await requireSalesRep();

  const raw = {
    firstName: formData.get("firstName") as string,
    lastName: formData.get("lastName") as string,
    email: formData.get("email") as string,
    aictherapy: (formData.get("aictherapy") as string) || undefined,
    license: (formData.get("license") as string) || undefined,
    websiteLink: (formData.get("websiteLink") as string) || undefined,
    addressOne: (formData.get("addressOne") as string) || undefined,
    addressTwo: (formData.get("addressTwo") as string) || undefined,
    city: (formData.get("city") as string) || undefined,
    state: (formData.get("state") as string) || undefined,
    zipCode: (formData.get("zipCode") as string) || undefined,
    country: (formData.get("country") as string) || undefined,
    phone: (formData.get("phone") as string) || undefined,
    mobilePhone: (formData.get("mobilePhone") as string) || undefined,
    officeContactNumber: (formData.get("officeContactNumber") as string) || undefined,
    fax: (formData.get("fax") as string) || undefined,
    nameOfPractice: (formData.get("nameOfPractice") as string) || undefined,
    yearsInPractice: (formData.get("yearsInPractice") as string) || undefined,
    credential: (formData.get("credential") as string) || undefined,
    patientsPerMonth: (formData.get("patientsPerMonth") as string) || undefined,
    bankName: (formData.get("bankName") as string) || undefined,
    swiftCode: (formData.get("swiftCode") as string) || undefined,
    bankAccountName: (formData.get("bankAccountName") as string) || undefined,
    bankAccountNumber: (formData.get("bankAccountNumber") as string) || undefined,
    routingNumber: (formData.get("routingNumber") as string) || undefined,
    bankAccountType: parseBankAccountType(formData.get("bankAccountType")),
    bankOwnershipType: parseBankOwnershipType(formData.get("bankOwnershipType")),
    fieldsOfSpeciality: formData.get("fieldsOfSpeciality")
      ? JSON.parse(formData.get("fieldsOfSpeciality") as string)
      : [],
    commission: 0, // only admin can set commission
  };

  const strValues: Record<string, string> = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, String(v ?? "")])
  );

  const validated = RepAddPhysicianSchema.safeParse(raw);
  const allErrors: Record<string, string[]> = validated.success
    ? {}
    : (z.flattenError(validated.error).fieldErrors as Record<string, string[]>);

  // Same rules as sign-up, the doctor's Edit Profile and the admin form
  for (const [k, v] of Object.entries(doctorFieldErrors(raw))) allErrors[k] ??= v;
  if (!raw.country?.trim())        allErrors.country        ??= ["Country is required."];
  if (validated.success && validated.data.fieldsOfSpeciality.length === 0) {
    allErrors.fieldsOfSpeciality ??= ["Please enter at least one specialty and click the Add button"];
  }

  // Bank details: one rule for every form (lib/bank/labels)
  Object.assign(allErrors, bankFieldErrors(raw) ?? {});

  if (Object.keys(allErrors).length > 0 || !validated.success) {
    return { errors: allErrors, values: strValues };
  }

  const exists = await prisma.partneringPhysician.findUnique({
    where: { email: validated.data.email },
  });
  if (exists) {
    return { errors: { email: ["A practitioner with this email already exists."] }, values: strValues };
  }
  // A WP account with this email that no current Pronuvia user has (e.g. left
  // by a deleted user) blocks the new account
  const takenInWp = await wooEmailTaken(validated.data.email);
  if (takenInWp) {
    return { errors: { email: [wooEmailTakenMessage(takenInWp, false)] }, values: strValues };
  }

  // As on the sign-up page: the email is the Login ID (and the WordPress
  // username). An email a Login ID can't hold leaves it unset: sign-in by email works.
  const loginId = LOGIN_ID_REGEX.test(validated.data.email) ? validated.data.email : undefined;
  if (loginId && await isLoginIdTaken(loginId)) {
    return { errors: { email: ["This email is already used as a Login ID by another account."] }, values: strValues };
  }

  if (validated.data.license) {
    const licenseExists = await prisma.partneringPhysician.findFirst({
      where: { license: validated.data.license },
    });
    if (licenseExists) {
      return { errors: { license: ["This license number is already registered with another practitioner."] }, values: strValues };
    }
  }

  const salesRepNote = (formData.get("salesRepNote") as string)?.trim() || null;

  // No password here: Speed to Lead sets it in WordPress when the account is
  // enabled (it comes here through the sync), or, without the sync, the
  // approval email has a link to choose one. Until then nobody knows it.
  const rest = normalizeBank(validated.data);
  const hashed = await hashPassword(randomBytes(24).toString("hex"));

  // Sales rep-added physicians are PENDING until admin approves (no setup email until approval)
  try {
    const { id } = await prisma.partneringPhysician.create({
      data: {
        ...rest,
        ...(loginId ? { loginId } : {}),
        password:          hashed,
        hasCustomPassword: false,
        salesRepNote,
        isApproved:  ApprovalStatus.PENDING,
        addedByRole: Role.SALES_REP,
        salesRepId:  session.userId,
        websiteLink: storedWebsite(rest.websiteLink),
        mobilePhone: storedMobilePhone(rest.mobilePhone),
        ...wpStamp("rep"),
      },
      select: { id: true },
    });
    scheduleDoctorPush(id);   // WordPress → New Applications
  } catch (err) {
    const field = duplicateKeyField(err);
    if (field === "loginId") return { errors: { email: ["This email is already used as a Login ID by another account."] }, values: strValues };
    if (field === "email")   return { errors: { email: ["A practitioner with this email already exists."] }, values: strValues };
    throw err;
  }

  try {
    const salesRep = await prisma.salesRepresentative.findUnique({
      where: { id: session.userId },
      select: { firstName: true, lastName: true },
    });
    const { subject, html } = doctorRegistrationEmail({
      firstName:    validated.data.firstName,
      lastName:     validated.data.lastName,
      salesRepName: salesRep ? `${salesRep.firstName} ${salesRep.lastName}` : undefined,
    });
    await sendMail({ to: validated.data.email, subject, html });
  } catch (err) {
    console.error("[email] signup confirmation FAILED for", validated.data.email, err);
  }

  try {
    const { subject, html } = salesRepDoctorSignupEmail({
      doctorFirstName: validated.data.firstName,
      doctorLastName:  validated.data.lastName,
    });
    await sendMail({ to: session.email, subject, html });
  } catch (err) {
    console.error("[email] salesRep doctor signup notification FAILED for", session.email, err);
  }

  revalidatePath("/sales/physicians");
  revalidatePath("/admin/approvals");
  return {
    success: true,
    message: "Practitioner submitted for admin approval.",
  };
}

export async function listMyPhysicians(filters?: { approvalStatus?: ApprovalStatus }) {
  const session = await requireSalesRep();

  return prisma.partneringPhysician.findMany({
    where: {
      salesRepId: session.userId,
      ...(filters?.approvalStatus ? { isApproved: filters.approvalStatus } : {}),
    },
    select: {
      id: true,
      isApproved: true,
      firstName: true,
      lastName: true,
      email: true,
      loginId: true,
      nameOfPractice: true,
      phone: true,
      commission: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

