"use server";

import { prisma }                       from "@/lib/db/prisma";
import { hashPassword }                 from "@/lib/auth/password";
import { randomBytes }                  from "node:crypto";
import { Role, ApprovalStatus }         from "@/generated/prisma/enums";
import { z }                            from "zod";
import { sendMail }                     from "@/lib/email/mailer";
import { doctorRegistrationEmail, newPhysicianApplicationEmail } from "@/lib/email/templates";

// New applications are also sent here, for the team to review
const APPLICATIONS_TO = "pronuvia@gmail.com";
import { LOGIN_ID_REGEX } from "@/lib/validations/login-id";
import { isLoginIdTaken } from "@/lib/auth/physician-lookup";
import { wooEmailTaken, wooEmailTakenMessage } from "@/lib/woo/customers";
import { scheduleDoctorPush, wpStamp } from "@/lib/woo/doctor-sync";
import { REQUIRED_CONSENT_ERROR } from "@/lib/content/signup-consents";
import { duplicateKeyField } from "@/lib/db/prisma-errors";
import { doctorFieldErrors, storedWebsite } from "@/lib/validations/doctor-rules";
import { storedMobilePhone } from "@/lib/validations/mobile-phone";

const BaseSchema = z.object({
  email:               z.string().email("Valid email is required"),
  consentProfessional:    z.boolean().refine((accepted) => accepted, REQUIRED_CONSENT_ERROR),
  consentAccountMessages: z.boolean(),
  consentMarketing:       z.boolean(),
  firstName:           z.string().min(1, "First name is required"),
  lastName:            z.string().min(1, "Last name is required"),
  aictherapy:          z.string().min(1, "This field is required"),
  license:             z.string().min(1, "Doctor's license number is required"),
  websiteLink:         z.string().optional(),
  country:             z.string().min(1, "Country is required"),
  addressOne:          z.string().min(1, "Address is required"),
  addressTwo:          z.string().optional(),
  city:                z.string().min(1, "City is required"),
  state:               z.string().min(1, "State is required"),
  zipCode:             z.string().min(1, "Zip code is required"),
  phone:               z.string().min(1, "Phone is required"),
  mobilePhone:         z.string().optional(),
  officeContactNumber: z.string().min(1, "Office contact person is required"),
  fax:                 z.string().optional(),
  nameOfPractice:      z.string().min(1, "Name of practice is required"),
  yearsInPractice:     z.string()
    .min(1, "Years in practice is required")
    .transform((val, ctx) => {
      const n = Number(val);
      if (isNaN(n) || !Number.isInteger(n)) {
        ctx.addIssue({ code: "custom", message: "Must be a valid number" });
        return z.NEVER;
      }
      if (n < 0) {
        ctx.addIssue({ code: "custom", message: "Must be 0 or more" });
        return z.NEVER;
      }
      return n;
    }),
  credential:          z.string().optional(),
  patientsPerMonth:    z.string().optional()
    .transform((val, ctx) => {
      if (!val) return undefined;
      const n = Number(val);
      if (isNaN(n) || !Number.isInteger(n)) {
        ctx.addIssue({ code: "custom", message: "Must be a valid whole number" });
        return z.NEVER;
      }
      if (n < 0) {
        ctx.addIssue({ code: "custom", message: "Must be 0 or more" });
        return z.NEVER;
      }
      return n;
    }),
});

const Schema = BaseSchema;

export type RegisterPhysicianState = {
  errors?:  Record<string, string[]>;
  message?: string;
  success?: boolean;
  values?:  Record<string, string>;
} | undefined;

export async function registerPhysician(
  _state: RegisterPhysicianState,
  formData: FormData
): Promise<RegisterPhysicianState> {
  const raw = {
    email:               (formData.get("email") as string)?.trim().toLowerCase(),
    consentProfessional:    formData.get("consentProfessional") === "true",
    consentAccountMessages: formData.get("consentAccountMessages") === "true",
    consentMarketing:       formData.get("consentMarketing") === "true",
    firstName:           (formData.get("firstName") as string)?.trim(),
    lastName:            (formData.get("lastName") as string)?.trim(),
    aictherapy:          (formData.get("aictherapy") as string)?.trim(),
    license:             (formData.get("license") as string)?.trim(),
    websiteLink:         (formData.get("websiteLink") as string)?.trim(),
    country:             (formData.get("country") as string)?.trim(),
    addressOne:          (formData.get("addressOne") as string)?.trim(),
    addressTwo:          (formData.get("addressTwo") as string) || undefined,
    city:                (formData.get("city") as string)?.trim(),
    state:               (formData.get("state") as string)?.trim() ?? "",
    zipCode:             (formData.get("zipCode") as string)?.trim(),
    phone:               (formData.get("phone") as string)?.trim(),
    mobilePhone:         (formData.get("mobilePhone") as string)?.trim() || undefined,
    officeContactNumber: (formData.get("officeContactNumber") as string)?.trim(),
    fax:                 (formData.get("fax") as string)?.trim(),
    nameOfPractice:      (formData.get("nameOfPractice") as string)?.trim(),
    yearsInPractice:     (formData.get("yearsInPractice") as string) ?? "",
    credential:          (formData.get("credential") as string)?.trim() || undefined,
    patientsPerMonth:    (formData.get("patientsPerMonth") as string) || undefined,
  };

  const strValues: Record<string, string> = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, String(v ?? "")])
  );

  // Same rules as the doctor's Edit Profile and the admin form (website must look like one)
  const ruleErrors = doctorFieldErrors(raw);
  const validated = Schema.safeParse(raw);
  if (!validated.success || Object.keys(ruleErrors).length) {
    return { errors: { ...ruleErrors, ...(validated.success ? {} : z.flattenError(validated.error).fieldErrors) }, values: strValues };
  }

  const { consentProfessional, consentAccountMessages, consentMarketing, ...validatedProfile } = validated.data;
  if (!consentProfessional) {
    return { errors: { consentProfessional: [REQUIRED_CONSENT_ERROR] }, values: strValues };
  }

  const specialtiesRaw = formData.get("fieldsOfSpeciality") as string;
  const fieldsOfSpeciality: string[] = specialtiesRaw ? JSON.parse(specialtiesRaw) : [];

  if (fieldsOfSpeciality.length === 0) {
    return { errors: { fieldsOfSpeciality: ["Please enter at least one specialty and click the Add button"] }, values: strValues };
  }

  const exists = await prisma.partneringPhysician.findUnique({
    where: { email: validated.data.email },
  });
  if (exists) {
    return { errors: { email: ["An account with this email already exists."] }, values: strValues };
  }
  // A WP account with this email that no current Pronuvia user has (e.g. left
  // by a deleted user) blocks the new account
  const takenInWp = await wooEmailTaken(validated.data.email);
  if (takenInWp) {
    return { errors: { email: [wooEmailTakenMessage(takenInWp, false)] }, values: strValues };
  }

  // The email is also the Login ID (and the WordPress username), as on the
  // client's Speed to Lead. An email a Login ID can't hold (over 64
  // characters, or unusual characters) leaves it unset: sign-in by email works.
  const loginId = LOGIN_ID_REGEX.test(validated.data.email) ? validated.data.email : undefined;
  if (loginId && await isLoginIdTaken(loginId)) {
    return { errors: { email: ["This email is already used as a Login ID by another account."] }, values: strValues };
  }

  const licenseExists = await prisma.partneringPhysician.findFirst({
    where: { license: validated.data.license },
  });
  if (licenseExists) {
    return { errors: { license: ["This license number is already registered with another practitioner."] }, values: strValues };
  }

  // No password at sign-up: Speed to Lead sets it in WordPress when the
  // account is enabled (it comes here through the sync), or, without the
  // sync, the approval email has a link to choose one. Until then nobody knows it.
  const rest = validatedProfile;
  const hashed = await hashPassword(randomBytes(24).toString("hex"));

  let createdId: string;
  try {
    ({ id: createdId } = await prisma.partneringPhysician.create({
      data: {
        ...rest,
        websiteLink: storedWebsite(rest.websiteLink),
        mobilePhone: storedMobilePhone(rest.mobilePhone),
        ...(loginId ? { loginId } : {}),
        password:          hashed,
        hasCustomPassword: false,
        fieldsOfSpeciality,
        consentProfessional,
        consentAccountMessages,
        consentMarketing,
        consentAt:         new Date(),
        isApproved:        ApprovalStatus.PENDING,
        addedByRole:       Role.PHYSICIAN,
        commission:        0,
        uplineCommission:  0,
        ...wpStamp("new"),
      },
      select: { id: true },
    }));
  } catch (err) {
    const field = duplicateKeyField(err);
    if (field === "loginId") return { errors: { email: ["This email is already used as a Login ID by another account."] }, values: strValues };
    if (field === "email")   return { errors: { email: ["An account with this email already exists."] }, values: strValues };
    throw err;
  }
  scheduleDoctorPush(createdId);   // WordPress → New Applications

  try {
    const { subject, html } = doctorRegistrationEmail({
      firstName: validated.data.firstName,
      lastName:  validated.data.lastName,
    });
    await sendMail({ to: validated.data.email, subject, html });
  } catch (err) {
    console.error("[email] signup confirmation FAILED for", validated.data.email, err);
  }

  // The team is told about the new application
  try {
    const d = validated.data;
    const { subject, html } = newPhysicianApplicationEmail({
      physicianId: createdId,
      firstName: d.firstName, lastName: d.lastName, email: d.email, loginId: loginId ?? d.email, phone: d.phone,
      nameOfPractice: d.nameOfPractice, license: d.license, fieldsOfSpeciality,
      address: [d.addressOne, d.addressTwo, [d.city, d.state, d.zipCode].filter(Boolean).join(", "), d.country].filter(Boolean).join(", "),
    });
    await sendMail({ to: APPLICATIONS_TO, subject, html, type: "New Practitioner Application", relatedId: createdId });
  } catch (err) {
    console.error("[email] new application notice FAILED:", err);
  }

  return {
    success: true,
    message: "Your application has been submitted! We will review it and email you once it is approved, with your password. You will sign in with your email.",
  };
}
