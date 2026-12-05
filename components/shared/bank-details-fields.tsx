"use client";

// The bank details part of every bank form (doctor and rep account pages, the
// "Bank Account Required" prompt, the admin forms): the same fields, names,
// order and checks everywhere. The server makes the same checks
// (lib/bank/labels.ts → bankFieldErrors).

import { useState } from "react";
import {
  BANK_ACCOUNT_TYPES, BANK_OWNERSHIP_TYPES, BANK_REQUIRED_NOTE,
  bankDigits, validAccountNumber, validRoutingNumber,
} from "@/lib/bank/labels";

const inp    = "w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 outline-none focus:border-gray-900 focus:ring-1 focus:ring-gray-900/30 transition bg-white";
const inpErr = "w-full border border-red-400 rounded-lg px-3 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 outline-none focus:border-red-400 focus:ring-1 focus:ring-red-300 transition bg-white";
const lbl    = "block text-xs font-semibold text-gray-500 mb-1";

export type BankDefaults = {
  bankName?: string | null; bankAccountName?: string | null; bankAccountNumber?: string | null;
  routingNumber?: string | null; swiftCode?: string | null;
  bankAccountType?: string | null; bankOwnershipType?: string | null;
};

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className={lbl}>{label}</label>
      {children}
      {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
    </div>
  );
}

/** Format problem of a typed number (empty = none; "missing" is left to the server). */
function accountFormatError(v: string) {
  return v.trim() && !validAccountNumber(v) ? "Digits only (4 to 17)" : undefined;
}
function routingFormatError(v: string) {
  if (!v.trim()) return undefined;
  if (!/^\d{9}$/.test(bankDigits(v))) return "Routing number must be 9 digits";
  return validRoutingNumber(v) ? undefined : "This is not a valid US routing number";
}

export function BankDetailsFields({
  defaults = {}, errors = {}, required = false, onMismatchChange,
}: {
  defaults?: BankDefaults;
  errors?: Record<string, string[] | undefined>;
  /** Every field must be filled in (the "Bank Account Required" prompt). */
  required?: boolean;
  /** Tells the form when the two account numbers differ, so it can hold the save. */
  onMismatchChange?: (mismatch: boolean) => void;
}) {
  const [account, setAccount] = useState(defaults.bankAccountNumber ?? "");
  const [confirm, setConfirm] = useState(defaults.bankAccountNumber ?? "");
  const [routing, setRouting] = useState(defaults.routingNumber ?? "");
  const [touched, setTouched] = useState<{ account?: boolean; routing?: boolean }>({});

  const mismatch = confirm !== "" && bankDigits(account) !== bankDigits(confirm);
  const report = (a: string, c: string) => onMismatchChange?.(c !== "" && bankDigits(a) !== bankDigits(c));

  // The six a payout needs carry * on every form (all of them, or none, can be saved)
  const req = " *";
  const accountErr = (touched.account ? accountFormatError(account) : undefined) ?? errors.bankAccountNumber?.[0];
  const routingErr = (touched.routing ? routingFormatError(routing) : undefined) ?? errors.routingNumber?.[0];

  return (
    <div className="space-y-4">
      <p className="text-xs text-gray-400">
        {required
          ? "Required to receive commission payouts. Account and routing numbers are digits only (routing number: 9 digits)."
          : `${BANK_REQUIRED_NOTE} Account and routing numbers are digits only (routing number: 9 digits).`}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label={`Bank Name${req}`} error={errors.bankName?.[0]}>
          <input name="bankName" required={required} defaultValue={defaults.bankName ?? ""} placeholder="e.g. Chase Bank"
            className={errors.bankName ? inpErr : inp} />
        </Field>
        <Field label={`Account Holder Name${req}`} error={errors.bankAccountName?.[0]}>
          <input name="bankAccountName" required={required} defaultValue={defaults.bankAccountName ?? ""} placeholder="Name on account"
            className={errors.bankAccountName ? inpErr : inp} />
        </Field>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label={`Account Number${req}`} error={accountErr}>
          <input name="bankAccountNumber" required={required} inputMode="numeric" autoComplete="off" value={account}
            onChange={(ev) => { setAccount(ev.target.value); report(ev.target.value, confirm); }}
            onBlur={() => setTouched((t) => ({ ...t, account: true }))}
            placeholder="Digits only" className={accountErr ? inpErr : inp} />
        </Field>
        <Field label={`Confirm Account Number${req}`} error={mismatch ? "Account numbers do not match" : undefined}>
          <input required={required} inputMode="numeric" autoComplete="off" value={confirm}
            onChange={(ev) => { setConfirm(ev.target.value); report(account, ev.target.value); }}
            placeholder="Re-enter account number" className={mismatch ? inpErr : inp} />
        </Field>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label={`Routing Number${req}`} error={routingErr}>
          <input name="routingNumber" required={required} inputMode="numeric" autoComplete="off" value={routing}
            onChange={(ev) => setRouting(ev.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, routing: true }))}
            placeholder="9 digits, e.g. 021000021" className={routingErr ? inpErr : inp} />
        </Field>
        <Field label="SWIFT (for International)">
          <input name="swiftCode" defaultValue={defaults.swiftCode ?? ""} placeholder="Optional, e.g. CHASUS33" className={inp} />
        </Field>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label={`Account Type${req}`} error={errors.bankAccountType?.[0]}>
          <select name="bankAccountType" required={required} defaultValue={defaults.bankAccountType ?? ""}
            className={errors.bankAccountType ? inpErr : inp}>
            <option value="">Select checking or savings</option>
            {BANK_ACCOUNT_TYPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <Field label={`Personal or Business${req}`} error={errors.bankOwnershipType?.[0]}>
          <select name="bankOwnershipType" required={required} defaultValue={defaults.bankOwnershipType ?? ""}
            className={errors.bankOwnershipType ? inpErr : inp}>
            <option value="">Select personal or business</option>
            {BANK_OWNERSHIP_TYPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
      </div>
    </div>
  );
}
