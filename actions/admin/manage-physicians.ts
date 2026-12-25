"use server";

import { parseBankAccountType, parseBankOwnershipType, bankFieldErrors, normalizeBank } from "@/lib/bank/labels";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/prisma";
import { requireAdmin } from "@/lib/auth/dal";
import { z } from "zod";
import { doctorFieldErrors, storedWebsite } from "@/lib/validations/doctor-rules";
import { storedMobilePhone } from "@/lib/validations/mobile-phone";
import { hashPassword } from "@/lib/auth/password";
import { generateResetToken } from "@/lib/auth/reset-token";
import { AddPhysicianSchema, UpdatePhysicianSchema } from "@/lib/validations/physician";
import { LOGIN_ID_REGEX } from "@/lib/validations/login-id";
import { randomBytes } from "node:crypto";
import { Role, ApprovalStatus } from "@/generated/prisma/enums";
import { sendMail, WELCOME_EMAIL_FROM } from "@/lib/email/mailer";
import { physicianApprovalEmail, salesRepPhysicianAssignedEmail } from "@/lib/email/templates";
import { doctorRegistrationEmail } from "@/lib/email/templates";
import { isLoginIdTaken } from "@/lib/auth/physician-lookup";
import { duplicateKeyField } from "@/lib/db/prisma-errors";
import { deleteWooCustomerNote, deleteWooCustomerOf, wooEmailTaken, wooEmailTakenMessage } from "@/lib/woo/customers";
import { doctorSyncOn, scheduleDoctorPush, scheduleDoctorSync, wpStamp, type WpField } from "@/lib/woo/doctor-sync";

export type PhysicianActionState = {
  errors?:  Record<string, string[]>;
  message?: string;
  success?: boolean;
  values?:  Record<string, string>;
} | undefined;

export async function adminCreatePhysician(
  _state: PhysicianActionState,
  formData: FormData
): Promise<PhysicianActionState> {
  const session = await requireAdmin();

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
    state: (formData.get("state") as string) ?? "",
    zipCode: (formData.get("zipCode") as string) || undefined,
    country: (formData.get("country") as string) ?? "",
    phone: (formData.get("phone") as string) || undefined,
    mobilePhone: (formData.get("mobilePhone") as string) || undefined,
    officeContactNumber: (formData.get("officeContactNumber") as string) || undefined,
    fax: (formData.get("fax") as string) || undefined,
    nameOfPractice: (formData.get("nameOfPractice") as string) || undefined,
    yearsInPractice: (formData.get("yearsInPractice") as string) ?? "",
    credential: (formData.get("credential") as string) || undefined,
    patientsPerMonth: (formData.get("patientsPerMonth") as string) || undefined,
    fieldsOfSpeciality: formData.get("fieldsOfSpeciality")
      ? JSON.parse(formData.get("fieldsOfSpeciality") as string)
      : [],
    commission:        Number(formData.get("commission") ?? 0),
    uplineCommission:  Number(formData.get("uplineCommission") ?? 0),
    salesRepId:        (formData.get("salesRepId") as string) || undefined,
    bankName:          (formData.get("bankName") as string) || undefined,
    bankAccountNumber: (formData.get("bankAccountNumber") as string) || undefined,
    bankAccountName:   (formData.get("bankAccountName") as string) || undefined,
    swiftCode:         (formData.get("swiftCode") as string) || undefined,
    routingNumber:     (formData.get("routingNumber") as string) || undefined,
    bankAccountType:   parseBankAccountType(formData.get("bankAccountType")),
    bankOwnershipType: parseBankOwnershipType(formData.get("bankOwnershipType")),
  };

  const strValues: Record<string, string> = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, String(v ?? "")])
  );

  // Same rules as sign-up and the doctor's Edit Profile
  const ruleErrors = doctorFieldErrors(raw);
  const validated = AddPhysicianSchema.safeParse(raw);
  if (!validated.success || Object.keys(ruleErrors).length) {
    return { errors: { ...ruleErrors, ...(validated.success ? {} : z.flattenError(validated.error).fieldErrors) }, values: strValues };
  }

  if (validated.data.fieldsOfSpeciality.length === 0) {
    return {
      errors: { fieldsOfSpeciality: ["Please enter at least one specialty and click the Add button"] },
      values: strValues,
    };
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
    return { errors: { email: [wooEmailTakenMessage(takenInWp, true)] }, values: strValues };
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

  // Bank details: one rule for every form (lib/bank/labels)
  const bankErrors = bankFieldErrors(validated.data);
  if (bankErrors) return { errors: bankErrors, values: strValues };

  const { salesRepId, ...rest } = normalizeBank(validated.data);

  // Determine approval status from which submit button was clicked
  const approvalAction = formData.get("approvalAction") as string;
  const isApproved = approvalAction === "pending"
    ? ApprovalStatus.PENDING
    : ApprovalStatus.APPROVED;

  // No password here: Speed to Lead sets it in WordPress when the account is
  // enabled (it comes here through the sync), or, without the sync, the
  // approval email has a link to choose one. Until then nobody knows it.
  const hashed = await hashPassword(randomBytes(24).toString("hex"));

  // Only generate a reset token if approving immediately
  const { token, expiry } = isApproved === ApprovalStatus.APPROVED
    ? generateResetToken()
    : { token: null, expiry: null };

  let createdPhysicianId: string;
  try {
    const created = await prisma.partneringPhysician.create({
      data: {
        ...rest,
        ...(loginId ? { loginId } : {}),
        salesRepId:          salesRepId ?? null,
        password:            hashed,
        hasCustomPassword:   false,
        isApproved,
        addedByRole:         Role.ADMIN,
        addedByAdminId:      session.userId,
        websiteLink:         storedWebsite(rest.websiteLink),
        mobilePhone:         storedMobilePhone(rest.mobilePhone),
        passwordResetToken:  token,
        passwordResetExpiry: expiry,
        ...wpStamp("commission", "uplineCommission", "rep", "approval"),
      },
    });
    createdPhysicianId = created.id;
  } catch (err) {
    const field = duplicateKeyField(err);
    if (field === "loginId") return { errors: { email: ["This email is already used as a Login ID by another account."] }, values: strValues };
    if (field === "email")   return { errors: { email: ["A practitioner with this email already exists."] }, values: strValues };
    throw err;
  }

  // Creates the Woo customer only when the physician is APPROVED
  scheduleDoctorSync(createdPhysicianId);

  // Registration confirmation for PENDING accounts (approval email covers the APPROVED path)
  if (isApproved === ApprovalStatus.PENDING) {
    try {
      const { subject, html } = doctorRegistrationEmail({
        firstName: rest.firstName,
        lastName:  rest.lastName,
      });
      await sendMail({ to: rest.email, subject, html });
    } catch (err) {
      console.error("[email] signup confirmation FAILED for", rest.email, err);
    }
  }

  // Send approval welcome email only when approving immediately. Not while
  // doctors are kept the same as in WordPress: Speed to Lead (Make) is told
  // there and sends the approval emails.
  if (isApproved === ApprovalStatus.APPROVED && token && !doctorSyncOn()) {
    const drEmail = physicianApprovalEmail({
      firstName:         rest.firstName,
      lastName:          rest.lastName,
      email:             rest.email,
      loginId:           loginId ?? rest.email,
      resetToken:        token,
      hasCustomPassword: false,
    });
    try {
      await sendMail({ to: rest.email, from: WELCOME_EMAIL_FROM, subject: drEmail.subject, html: drEmail.html, type: "Welcome Email", relatedId: createdPhysicianId });
    } catch (err) {
      console.error("[email] physicianApprovalEmail failed:", err);
    }
  }

  // 2) If assigned to a sales rep, notify them
  if (salesRepId) {
    const salesRep = await prisma.salesRepresentative.findUnique({
      where: { id: salesRepId },
      select: { firstName: true, email: true },
    });
    if (salesRep) {
      const repEmail = salesRepPhysicianAssignedEmail({
        salesRepFirstName:   salesRep.firstName,
        physicianFirstName:  rest.firstName,
        physicianLastName:   rest.lastName,
        physicianEmail:      rest.email,
        nameOfPractice:      rest.nameOfPractice,
      });
      try {
        await sendMail({ to: salesRep.email, subject: repEmail.subject, html: repEmail.html });
      } catch (err) {
        console.error("[email] salesRepPhysicianAssigned failed:", err);
      }
    }
  }

  revalidatePath("/admin/physicians");
  revalidatePath("/admin/approvals");
  return {
    success: true,
    message: isApproved === ApprovalStatus.APPROVED
      ? "Practitioner created and approved. Password setup email sent."
      : "Practitioner created and placed in pending approval.",
  };
}

export async function updatePhysician(
  id: string,
  _state: PhysicianActionState,
  formData: FormData
): Promise<PhysicianActionState> {
  await requireAdmin();

  const raw = {
    firstName: (formData.get("firstName") as string) || undefined,
    lastName: (formData.get("lastName") as string) || undefined,
    email: (formData.get("email") as string) || undefined,
    loginId: (formData.get("loginId") as string) || undefined,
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
    yearsInPractice: formData.get("yearsInPractice")
      ? Number(formData.get("yearsInPractice"))
      : undefined,
    credential: (formData.get("credential") as string) || undefined,
    patientsPerMonth: formData.get("patientsPerMonth")
      ? Number(formData.get("patientsPerMonth"))
      : undefined,
    fieldsOfSpeciality: formData.get("fieldsOfSpeciality")
      ? JSON.parse(formData.get("fieldsOfSpeciality") as string)
      : undefined,
    commission:        formData.get("commission")       ? Number(formData.get("commission"))      : undefined,
    uplineCommission:  formData.get("uplineCommission") ? Number(formData.get("uplineCommission")) : undefined,
    salesRepId:        (formData.get("salesRepId")        as string) || undefined,
    bankName:          (formData.get("bankName")           as string) || undefined,
    bankAccountNumber: (formData.get("bankAccountNumber")  as string) || undefined,
    bankAccountName:   (formData.get("bankAccountName")    as string) || undefined,
    swiftCode:         (formData.get("swiftCode")          as string) || undefined,
    routingNumber:     (formData.get("routingNumber")      as string) || undefined,
    bankAccountType:   parseBankAccountType(formData.get("bankAccountType")),
    bankOwnershipType: parseBankOwnershipType(formData.get("bankOwnershipType")),
  };

  const validated = UpdatePhysicianSchema.safeParse(raw);
  if (!validated.success) {
    return { errors: z.flattenError(validated.error).fieldErrors };
  }

  const physician = await prisma.partneringPhysician.findUnique({ where: { id } });
  if (!physician) {
    return { message: "Practitioner not found." };
  }

  // Same rules as sign-up and the doctor's Edit Profile (a website kept as it was is not checked again)
  const ruleErrors = doctorFieldErrors(raw, { savedWebsite: physician.websiteLink });
  if (Object.keys(ruleErrors).length) return { errors: ruleErrors };
  if (validated.data.websiteLink !== undefined) validated.data.websiteLink = storedWebsite(validated.data.websiteLink) ?? undefined;

  if (validated.data.email && validated.data.email !== physician.email) {
    const emailTaken = await prisma.partneringPhysician.findUnique({ where: { email: validated.data.email } });
    if (emailTaken) return { errors: { email: ["This email is already in use."] } };
  }

  if (validated.data.license) {
    const licenseExists = await prisma.partneringPhysician.findFirst({
      where: { license: validated.data.license, NOT: { id } },
    });
    if (licenseExists) {
      return { errors: { license: ["This license number is already registered with another practitioner."] } };
    }
  }

  if (validated.data.loginId && await isLoginIdTaken(validated.data.loginId, id)) {
    return { errors: { loginId: ["This Login ID is already in use."] } };
  }

  const bankErrors = bankFieldErrors(validated.data);
  if (bankErrors) return { errors: bankErrors };

  const salesRepIdToSet = (formData.get("salesRepId") as string)?.trim() || null;

  const { commission, uplineCommission } = validated.data;
  const changed: WpField[] = [];
  if (commission !== undefined && commission !== physician.commission) changed.push("commission");
  if (uplineCommission !== undefined && uplineCommission !== physician.uplineCommission) changed.push("uplineCommission");
  if (salesRepIdToSet !== (physician.salesRepId ?? null)) changed.push("rep");

  try {
    await prisma.partneringPhysician.update({
      where: { id },
      data: {
        ...normalizeBank(validated.data),
        // Explicit, so an emptied field clears it
        ...(formData.has("mobilePhone") && { mobilePhone: storedMobilePhone(formData.get("mobilePhone")) }),
        salesRepId: salesRepIdToSet,
        ...wpStamp(...changed),
      },
    });
  } catch (err) {
    const field = duplicateKeyField(err);
    if (field === "loginId") return { errors: { loginId: ["This Login ID is already in use."] } };
    if (field === "email")   return { errors: { email: ["This email is already in use."] } };
    throw err;
  }

  scheduleDoctorSync(id);

  revalidatePath("/admin/physicians");
  revalidatePath(`/admin/physicians/${id}`);
  revalidatePath(`/admin/physicians/${id}/edit`);
  revalidatePath("/admin/approvals");
  revalidatePath(`/admin/approvals/${id}`);
  revalidatePath(`/admin/approvals/${id}/edit`);
  return { success: true, message: "Practitioner updated successfully." };
}

export async function updateUplineCommission(
  physicianId: string,
  uplineCommission: number,
): Promise<PhysicianActionState> {
  await requireAdmin();

  if (uplineCommission < 0 || uplineCommission > 100) {
    return { message: "Commission must be between 0 and 100." };
  }

  const physician = await prisma.partneringPhysician.findUnique({ where: { id: physicianId } });
  if (!physician) return { message: "Practitioner not found." };

  await prisma.partneringPhysician.update({
    where: { id: physicianId },
    data: { uplineCommission, ...wpStamp("uplineCommission") },
  });
  scheduleDoctorPush(physicianId);

  revalidatePath(`/admin/physicians/${physicianId}`);
  if (physician.salesRepId) revalidatePath(`/admin/sales-reps/${physician.salesRepId}`);
  return { success: true, message: "Upline commission updated." };
}

export async function updateDoctorCommission(
  physicianId: string,
  commission: number,
): Promise<PhysicianActionState> {
  await requireAdmin();

  if (commission < 0 || commission > 100) {
    return { message: "Commission must be between 0 and 100." };
  }

  const physician = await prisma.partneringPhysician.findUnique({ where: { id: physicianId } });
  if (!physician) return { message: "Practitioner not found." };

  await prisma.partneringPhysician.update({
    where: { id: physicianId },
    data: { commission, ...wpStamp("commission") },
  });
  scheduleDoctorPush(physicianId);

  revalidatePath(`/admin/physicians/${physicianId}`);
  if (physician.salesRepId) revalidatePath(`/admin/sales-reps/${physician.salesRepId}`);
  return { success: true, message: "Doctor commission updated." };
}

export async function deletePhysician(id: string): Promise<PhysicianActionState> {
  await requireAdmin();

  const physician = await prisma.partneringPhysician.findUnique({ where: { id } });
  if (!physician) {
    return { message: "Practitioner not found." };
  }

  // Their WP customer account goes too (before, while we still know it)
  const wp = await deleteWooCustomerOf("PHYSICIAN", id);
  await prisma.partneringPhysician.delete({ where: { id } });
  revalidatePath("/admin/physicians");
  return { success: true, message: `Practitioner deleted.${deleteWooCustomerNote(wp)}` };
}

export async function getPhysicianById(id: string) {
  await requireAdmin();
  return prisma.partneringPhysician.findUnique({
    where: { id },
    select: {
      id: true, isApproved: true,
      firstName: true, lastName: true, email: true, loginId: true,
      phone: true, mobilePhone: true, officeContactNumber: true, fax: true,
      aictherapy: true, license: true, websiteLink: true,
      addressOne: true, addressTwo: true, city: true, state: true, zipCode: true, country: true,
      nameOfPractice: true, yearsInPractice: true, credential: true, patientsPerMonth: true, fieldsOfSpeciality: true,
      commission: true, uplineCommission: true,
      bankName: true, bankAccountNumber: true, bankAccountName: true, swiftCode: true, routingNumber: true,
      bankAccountType: true, bankOwnershipType: true,
      addedByRole: true, salesRepId: true,
      salesRep: { select: { name: true, email: true, firstName: true, lastName: true } },
      consentProfessional: true, consentAccountMessages: true, consentMarketing: true, consentAt: true,
      wpSyncNote: true,
      createdAt: true, updatedAt: true,
    },
  });
}

export async function listPhysicians(filters?: {
  approvalStatus?: ApprovalStatus;
}) {
  await requireAdmin();

  return prisma.partneringPhysician.findMany({
    where: filters?.approvalStatus
      ? { isApproved: filters.approvalStatus }
      : undefined,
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
      addedByRole: true,
      salesRepId: true,
      salesRep: { select: { name: true, email: true } },
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

