// One set of rules for a doctor's profile, used by every form that saves one:
// website sign-up, the doctor's own Edit Profile, the admin add / edit form and
// the rep's "Add Physician". Client-safe (no server imports).

import { validMobilePhone, MOBILE_PHONE_ERROR } from "./mobile-phone";

/** Fields every form needs (the same as sign-up). Mobile phone, fax, credential, patients per month and website are optional. */
export const DOCTOR_REQUIRED: Record<string, string> = {
  phone:               "Phone is required",
  officeContactNumber: "Office contact is required",
  nameOfPractice:      "Name of practice is required",
  license:             "License number is required",
  aictherapy:          "This field is required",
  addressOne:          "Address is required",
  city:                "City is required",
  state:               "State is required",
  zipCode:             "ZIP code is required",
};

const WEBSITE_RE = /^https?:\/\/[^\s/?#.]+(\.[^\s/?#.]+)*\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i;

/** "www.clinic.com" → "https://www.clinic.com"; empty stays empty. */
export function normalizeWebsite(v: string | null | undefined): string {
  const s = String(v ?? "").trim();
  if (!s) return "";
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

/** A website like www.clinic.com, clinic.com or https://clinic.com (empty is fine). */
export function validWebsite(v: string | null | undefined): boolean {
  const s = normalizeWebsite(v);
  return !s || WEBSITE_RE.test(s);
}

export const WEBSITE_ERROR = "Enter a website like www.yourclinic.com, or leave it empty";

/**
 * Errors for the rules above, by field name (empty object when fine).
 * `savedWebsite`: the website already on the profile. Kept as it is, it is not
 * checked again, so a doctor whose sign-up saved something like "Website" can
 * still save the rest of the profile.
 */
export function doctorFieldErrors(
  raw: Record<string, unknown>,
  opts: { savedWebsite?: string | null } = {},
): Record<string, string[]> {
  const e: Record<string, string[]> = {};
  for (const [k, msg] of Object.entries(DOCTOR_REQUIRED)) {
    if (!String(raw[k] ?? "").trim()) e[k] = [msg];
  }
  const site = String(raw.websiteLink ?? "").trim();
  const unchanged = opts.savedWebsite != null && site === String(opts.savedWebsite).trim();
  if (site && !unchanged && !validWebsite(site)) e.websiteLink = [WEBSITE_ERROR];
  if (!validMobilePhone(raw.mobilePhone)) e.mobilePhone = [MOBILE_PHONE_ERROR];
  return e;
}

/** The website as stored: https:// added when it is a real website, left as is when unchanged, null when empty. */
export function storedWebsite(v: string | null | undefined): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  return validWebsite(s) ? normalizeWebsite(s) : s;
}
