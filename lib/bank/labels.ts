// Bank account details shared by the doctor / rep account pages, the admin
// forms and Commission Payout: the choices, how they read, and when the
// details are complete enough for a payout.

export const BANK_ACCOUNT_TYPES = [
  { value: "CHECKING", label: "Checking" },
  { value: "SAVINGS",  label: "Savings" },
] as const;

export const BANK_OWNERSHIP_TYPES = [
  { value: "PERSONAL", label: "Personal" },
  { value: "BUSINESS", label: "Business" },
] as const;

export type BankAccountTypeValue   = (typeof BANK_ACCOUNT_TYPES)[number]["value"];
export type BankOwnershipTypeValue = (typeof BANK_OWNERSHIP_TYPES)[number]["value"];

export function bankAccountTypeLabel(v: string | null | undefined): string | null {
  return BANK_ACCOUNT_TYPES.find((o) => o.value === v)?.label ?? null;
}

export function bankOwnershipLabel(v: string | null | undefined): string | null {
  return BANK_OWNERSHIP_TYPES.find((o) => o.value === v)?.label ?? null;
}

/** A form value ("" = not chosen) as the enum, or undefined. */
export function parseBankAccountType(v: FormDataEntryValue | null): BankAccountTypeValue | undefined {
  return BANK_ACCOUNT_TYPES.find((o) => o.value === v)?.value;
}

export function parseBankOwnershipType(v: FormDataEntryValue | null): BankOwnershipTypeValue | undefined {
  return BANK_OWNERSHIP_TYPES.find((o) => o.value === v)?.value;
}

export type BankFields = {
  bankName?:          string | null;
  bankAccountNumber?: string | null;
  bankAccountName?:   string | null;
  bankAccountType?:   string | null;
  bankOwnershipType?: string | null;
  routingNumber?:     string | null;
};

// One rule for every bank form (doctor, rep, admin) and for the payout:
// these six are needed to be paid; SWIFT is optional (international only).
export const BANK_REQUIRED_NOTE =
  "Required to receive commission payouts: bank name, account holder name, account number, routing number, account type and personal or business. You can leave all of them empty and add them later.";

/** "0210-0002 1" → "021000021": spaces and dashes are allowed while typing. */
export const bankDigits = (v: string | null | undefined) => String(v ?? "").replace(/[\s-]/g, "");

/** US account number: digits only, 4 to 17 of them. */
export function validAccountNumber(v: string | null | undefined): boolean {
  return /^\d{4,17}$/.test(bankDigits(v));
}

/** US (ABA) routing number: 9 digits whose checksum adds up. */
export function validRoutingNumber(v: string | null | undefined): boolean {
  const d = bankDigits(v);
  if (!/^\d{9}$/.test(d)) return false;
  const n = d.split("").map(Number);
  return (3 * (n[0] + n[3] + n[6]) + 7 * (n[1] + n[4] + n[7]) + (n[2] + n[5] + n[8])) % 10 === 0;
}

/** Everything a payout needs, in the right format (the same check the payout approval makes). */
export function bankDetailsComplete(u: BankFields | null | undefined): boolean {
  return Boolean(
    u?.bankName?.trim() && u.bankAccountName?.trim() && u.bankAccountType && u.bankOwnershipType
    && validAccountNumber(u.bankAccountNumber) && validRoutingNumber(u.routingNumber),
  );
}

/** Some bank details are there, but not all a payout needs. */
export function bankDetailsPartial(u: BankFields | null | undefined): boolean {
  return Boolean(u?.bankName || u?.bankAccountNumber || u?.bankAccountName || u?.routingNumber) && !bankDetailsComplete(u);
}

/**
 * Checks bank details being saved. All empty is fine (added later); once any
 * is filled in, the six a payout needs must all be there and the numbers
 * must be digits (routing: 9, with a valid checksum). Errors by field name,
 * or null when they can be saved.
 */
export function bankFieldErrors(u: BankFields): Record<string, string[]> | null {
  const filled = [u.bankName, u.bankAccountName, u.bankAccountNumber, u.routingNumber, u.bankAccountType, u.bankOwnershipType]
    .some((v) => String(v ?? "").trim() !== "");
  if (!filled) return null;
  const e: Record<string, string[]> = {};
  if (!u.bankName?.trim())        e.bankName = ["Enter the bank name"];
  if (!u.bankAccountName?.trim()) e.bankAccountName = ["Enter the name on the account"];
  if (!String(u.bankAccountNumber ?? "").trim()) e.bankAccountNumber = ["Enter the account number"];
  else if (!validAccountNumber(u.bankAccountNumber)) e.bankAccountNumber = ["Digits only (4 to 17)"];
  if (!String(u.routingNumber ?? "").trim()) e.routingNumber = ["Enter the routing number"];
  else if (!/^\d{9}$/.test(bankDigits(u.routingNumber))) e.routingNumber = ["Routing number must be 9 digits"];
  else if (!validRoutingNumber(u.routingNumber)) e.routingNumber = ["This is not a valid US routing number"];
  if (!u.bankAccountType)   e.bankAccountType = ["Select checking or savings"];
  if (!u.bankOwnershipType) e.bankOwnershipType = ["Select personal or business"];
  return Object.keys(e).length ? e : null;
}

/**
 * Bank details as they are stored: empty → null (so clearing a field clears
 * it), the numbers as digits only. Only the bank fields given are returned.
 */
export function normalizeBank<T extends BankFields & { swiftCode?: string | null }>(u: T): T {
  const t = (v: string | null | undefined) => (String(v ?? "").trim() || null);
  const out = { ...u } as Record<string, unknown>;
  for (const k of ["bankName", "bankAccountName", "swiftCode"] as const) if (k in u) out[k] = t(u[k]);
  for (const k of ["bankAccountNumber", "routingNumber"] as const) if (k in u) out[k] = t(u[k]) ? bankDigits(u[k]) : null;
  for (const k of ["bankAccountType", "bankOwnershipType"] as const) if (k in u) out[k] = u[k] || null;
  return out as T;
}
