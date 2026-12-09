// The optional "Mobile Phone Number" (doctors and reps): + and numbers only.
// Client-safe (no server imports): the forms check it as the field is left,
// the server checks it again on save.

const MOBILE_RE = /^\+?\d{7,15}$/;

/** Empty is fine; otherwise digits only, an optional + at the start, 7–15 digits. */
export function validMobilePhone(v: unknown): boolean {
  const s = String(v ?? "").trim();
  return !s || MOBILE_RE.test(s);
}

export const MOBILE_PHONE_ERROR = "Use + and numbers only, e.g. +13105551234 (or leave it empty)";

/** As stored: trimmed, null when empty. */
export function storedMobilePhone(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return s || null;
}
