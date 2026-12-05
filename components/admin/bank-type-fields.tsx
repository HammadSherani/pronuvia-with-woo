"use client";

import { BANK_ACCOUNT_TYPES, BANK_OWNERSHIP_TYPES } from "@/lib/bank/labels";

type Props = {
  className?:   string;
  labelClass:   string;
  selectClass:  string;
  /** Server errors for the two selects (shown under them, red border) */
  errors?:      { bankAccountType?: string[]; bankOwnershipType?: string[] };
  errorClass?:  string;
} & (
  // Controlled (the form keeps the values in state)
  | { accountType: string; onAccountType: (v: string) => void; ownership: string; onOwnership: (v: string) => void;
      defaultAccountType?: never; defaultOwnership?: never }
  // Uncontrolled
  | { defaultAccountType?: string; defaultOwnership?: string;
      accountType?: never; onAccountType?: never; ownership?: never; onOwnership?: never }
);

/**
 * "Account Type" (checking / savings) and "Personal or Business" selects for
 * the admin doctor and rep forms. Both are needed before a payout can be
 * approved; all bank details can be left empty and added later.
 */
export function BankTypeFields(p: Props) {
  const typeValue = p.onAccountType ? { value: p.accountType, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => p.onAccountType!(e.target.value) } : { defaultValue: p.defaultAccountType ?? "" };
  const ownValue  = p.onOwnership   ? { value: p.ownership,   onChange: (e: React.ChangeEvent<HTMLSelectElement>) => p.onOwnership!(e.target.value) }   : { defaultValue: p.defaultOwnership ?? "" };
  const typeErr = p.errors?.bankAccountType?.[0];
  const ownErr  = p.errors?.bankOwnershipType?.[0];
  return (
    <div className={p.className}>
      <div>
        <label className={p.labelClass} htmlFor="bankAccountType">Account Type *</label>
        <select id="bankAccountType" name="bankAccountType" className={typeErr && p.errorClass ? p.errorClass : p.selectClass} {...typeValue}>
          <option value="">Select checking or savings</option>
          {BANK_ACCOUNT_TYPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {typeErr && <p className="text-xs text-red-500 mt-1">{typeErr}</p>}
      </div>
      <div>
        <label className={p.labelClass} htmlFor="bankOwnershipType">Personal or Business *</label>
        <select id="bankOwnershipType" name="bankOwnershipType" className={ownErr && p.errorClass ? p.errorClass : p.selectClass} {...ownValue}>
          <option value="">Select personal or business</option>
          {BANK_OWNERSHIP_TYPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {ownErr && <p className="text-xs text-red-500 mt-1">{ownErr}</p>}
      </div>
    </div>
  );
}
