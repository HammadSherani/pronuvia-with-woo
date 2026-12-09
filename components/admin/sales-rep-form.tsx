"use client";

import { BankTypeFields } from "@/components/admin/bank-type-fields";
import { BANK_REQUIRED_NOTE } from "@/lib/bank/labels";
import { addressLabels } from "@/components/shared/address-fields";
import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { Country, State } from "country-state-city";
import { toLineAddress } from "@/lib/addresses/formats";
import type { SalesRepActionState } from "@/actions/admin/manage-sales-reps";
import { useKeepValuesSubmit } from "@/lib/forms/use-keep-values-submit";
import { useMobilePhoneCheck } from "@/components/shared/use-website-check";

interface SalesRepFormProps {
  action: (state: SalesRepActionState, formData: FormData) => Promise<SalesRepActionState>;
  submitLabel: string;
  backHref: string;
  successRedirect?: string;
  isEdit?: boolean;
  defaults?: {
    firstName?: string; lastName?: string; email?: string; loginId?: string; phone?: string; mobilePhone?: string;
    commission?: number; billingAddress?: string; shippingAddress?: string;
    bankName?: string; bankAccountNumber?: string; bankAccountName?: string; swiftCode?: string; routingNumber?: string;
    bankAccountType?: string; bankOwnershipType?: string;
  };
}

const base   = "w-full border rounded-lg px-3.5 py-2.5 text-sm text-gray-700 placeholder:text-gray-400 outline-none focus:ring-1 transition bg-white";
const ok     = "border-gray-200 focus:border-gray-900 focus:ring-gray-900";
const errCls = "border-red-300 focus:border-red-400 focus:ring-red-300";
const icls   = (e?: string) => `${base} ${e ? errCls : ok}`;

const sec  = "bg-white rounded-xl border border-gray-100 shadow-sm p-6 mb-5";
const head = "text-sm font-semibold text-gray-700 mb-4 pb-3 border-b border-gray-100";
const lbl  = "block text-sm font-medium text-gray-700 mb-1.5";

function FE({ msg }: { msg?: string }) {
  return msg ? <p className="text-xs text-red-500 mt-1">{msg}</p> : null;
}
function Req() { return <span className="text-red-400"> *</span>; }

type AddrFields = { line1: string; line2: string; city: string; zipCode: string; country: string; state: string };
const emptyAddr = (): AddrFields => ({ line1: "", line2: "", city: "", zipCode: "", country: "", state: "" });

// Either saved shape (this form's, or the rep's own account form's)
function parseAddr(raw?: string | null): AddrFields {
  return raw ? toLineAddress(raw) : emptyAddr();
}

export function SalesRepForm({ action, submitLabel, backHref, successRedirect, isEdit, defaults }: SalesRepFormProps) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const router   = useRouter();
  const formRef  = useRef<HTMLFormElement>(null);
  const [accNum,        setAccNum]        = useState(defaults?.bankAccountNumber ?? "");
  const [confirmAccNum, setConfirmAccNum] = useState(defaults?.bankAccountNumber ?? "");
  const [accNumError,   setAccNumError]   = useState("");

  const [billing,  setBilling]  = useState<AddrFields>(() => parseAddr(defaults?.billingAddress));
  const [shipping, setShipping] = useState<AddrFields>(() => parseAddr(defaults?.shippingAddress));

  const billingStates  = billing.country  ? State.getStatesOfCountry(billing.country)  : [];
  const shippingStates = shipping.country ? State.getStatesOfCountry(shipping.country) : [];
  const allCountries   = Country.getAllCountries();

  useEffect(() => {
    if (!state) return;
    if (state.success) {
      toast.success(state.message ?? "Saved successfully");
      if (successRedirect) router.push(successRedirect);
    } else if (state.message && !state.errors) {
      toast.error(state.message);
    } else if (state.errors) {
      const firstError = Object.values(state.errors).flat()[0];
      if (firstError) toast.error(String(firstError));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const e = state?.errors ?? {};
  const mob = useMobilePhoneCheck(e.mobilePhone?.[0]);

  // Client-side check before the server action; returning false cancels submit
  function checkAccountNumbers() {
    if (accNum && accNum !== confirmAccNum) {
      setAccNumError("Account numbers do not match");
      return false;
    }
    setAccNumError("");
  }

  // Keeps typed values on screen when the server returns an error
  const handleSubmit = useKeepValuesSubmit(formAction, checkAccountNumbers);

  function onAccNumChange(val: string) {
    setAccNum(val);
    if (confirmAccNum) setAccNumError(val !== confirmAccNum ? "Account numbers do not match" : "");
  }

  function onConfirmChange(val: string) {
    setConfirmAccNum(val);
    setAccNumError(val !== accNum ? "Account numbers do not match" : "");
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} noValidate>

      {/* ── Personal Info ── */}
      <div className={sec}>
        <p className={head}>Personal Information</p>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className={lbl}>First Name<Req /></label>
            <input name="firstName" className={icls(e.firstName?.[0])} placeholder="John" defaultValue={defaults?.firstName} />
            <FE msg={e.firstName?.[0]} />
          </div>
          <div>
            <label className={lbl}>Last Name<Req /></label>
            <input name="lastName" className={icls(e.lastName?.[0])} placeholder="Smith" defaultValue={defaults?.lastName} />
            <FE msg={e.lastName?.[0]} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={lbl}>Email<Req /></label>
            <input name="email" type="email" className={icls(e.email?.[0])} placeholder="john@example.com" defaultValue={defaults?.email} />
            <FE msg={e.email?.[0]} />
          </div>
          <div>
            <label className={lbl}>Login ID{!isEdit && <Req />}</label>
            <input name="loginId" type="text" autoComplete="username" className={icls(e.loginId?.[0])} placeholder="e.g. john.smith" defaultValue={defaults?.loginId} />
            <FE msg={e.loginId?.[0]} />
            <p className="text-[11px] text-gray-400 mt-1">
              {isEdit ? "Leave as is to keep the current Login ID. " : ""}The rep can sign in with this or their email (3–64 characters — letters, numbers, . _ - @ +).
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 mt-4">
          <div>
            <label className={lbl}>Phone Number</label>
            <input name="phone" className={icls()} placeholder="+1 555 000 0000" defaultValue={defaults?.phone} />
          </div>
          <div>
            <label className={lbl}>Mobile Phone Number <span className="font-normal text-gray-400">(Optional)</span></label>
            <input name="mobilePhone" type="tel" inputMode="tel" className={icls(mob.error)} placeholder="+13105551234" defaultValue={defaults?.mobilePhone ?? ""} onBlur={mob.onBlur} onChange={mob.onChange} />
            <FE msg={mob.error} />
          </div>
        </div>
      </div>

      {/* ── Financial Settings ── */}
      <div className={sec}>
        <p className={head}>Financial Settings</p>
        <div className="max-w-xs">
          <label className={lbl}>Self Commission (%)<Req /></label>
          <div className="relative">
            <input name="commission" type="number" step="0.01" min="0" max="100"
              className={icls(e.commission?.[0])} placeholder="0.00" defaultValue={defaults?.commission ?? 0} />
            <span className="absolute right-8 top-1/2 -translate-y-1/2 text-sm text-gray-400 font-medium">%</span>
          </div>
          <FE msg={e.commission?.[0]} />
        </div>
      </div>

      {/* ── Logistics ── */}
      {/* Serialize structured address as JSON into hidden inputs */}
      <input type="hidden" name="billingAddress"  value={JSON.stringify(billing)} />
      <input type="hidden" name="shippingAddress" value={JSON.stringify(shipping)} />

      <div className={sec}>
        <p className={head}>Billing Address</p>
        <div className="mb-4">
          <label className={lbl}>Address Line 1</label>
          <input className={icls()} placeholder="123 Main St" value={billing.line1}
            onChange={e => setBilling(p => ({ ...p, line1: e.target.value }))} />
        </div>
        <div className="mb-4">
          <label className={lbl}>Address Line 2 <span className="text-xs font-normal text-gray-400">(Optional)</span></label>
          <input className={icls()} placeholder="Suite 400" value={billing.line2}
            onChange={e => setBilling(p => ({ ...p, line2: e.target.value }))} />
        </div>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className={lbl}>City</label>
            <input className={icls()} placeholder="Los Angeles" value={billing.city}
              onChange={e => setBilling(p => ({ ...p, city: e.target.value }))} />
          </div>
          <div>
            <label className={lbl}>{addressLabels(billing.country).postcode}</label>
            <input className={icls()} placeholder="90001" value={billing.zipCode}
              onChange={e => setBilling(p => ({ ...p, zipCode: e.target.value }))} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={lbl}>Country</label>
            <select className={icls()} value={billing.country}
              onChange={e => setBilling(p => ({ ...p, country: e.target.value, state: "" }))}>
              <option value="">Select Country</option>
              {allCountries.map(c => (
                <option key={c.isoCode} value={c.isoCode}>{c.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={lbl}>{addressLabels(billing.country).region}</label>
            {billingStates.length > 0 ? (
              <select className={icls()} value={billing.state}
                onChange={e => setBilling(p => ({ ...p, state: e.target.value }))}>
                <option value="">Select State</option>
                {billingStates.map(s => (
                  <option key={s.isoCode} value={s.isoCode}>{s.name}</option>
                ))}
              </select>
            ) : (
              <input className={icls()} placeholder={addressLabels(billing.country).region} value={billing.state}
                onChange={e => setBilling(p => ({ ...p, state: e.target.value }))} />
            )}
          </div>
        </div>
      </div>

      <div className={sec}>
        <p className={head}>Shipping Address</p>
        <div className="mb-4">
          <label className={lbl}>Address Line 1</label>
          <input className={icls()} placeholder="123 Main St" value={shipping.line1}
            onChange={e => setShipping(p => ({ ...p, line1: e.target.value }))} />
        </div>
        <div className="mb-4">
          <label className={lbl}>Address Line 2 <span className="text-xs font-normal text-gray-400">(Optional)</span></label>
          <input className={icls()} placeholder="Suite 400" value={shipping.line2}
            onChange={e => setShipping(p => ({ ...p, line2: e.target.value }))} />
        </div>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className={lbl}>City</label>
            <input className={icls()} placeholder="Los Angeles" value={shipping.city}
              onChange={e => setShipping(p => ({ ...p, city: e.target.value }))} />
          </div>
          <div>
            <label className={lbl}>{addressLabels(shipping.country).postcode}</label>
            <input className={icls()} placeholder="90001" value={shipping.zipCode}
              onChange={e => setShipping(p => ({ ...p, zipCode: e.target.value }))} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={lbl}>Country</label>
            <select className={icls()} value={shipping.country}
              onChange={e => setShipping(p => ({ ...p, country: e.target.value, state: "" }))}>
              <option value="">Select Country</option>
              {allCountries.map(c => (
                <option key={c.isoCode} value={c.isoCode}>{c.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={lbl}>{addressLabels(shipping.country).region}</label>
            {shippingStates.length > 0 ? (
              <select className={icls()} value={shipping.state}
                onChange={e => setShipping(p => ({ ...p, state: e.target.value }))}>
                <option value="">Select State</option>
                {shippingStates.map(s => (
                  <option key={s.isoCode} value={s.isoCode}>{s.name}</option>
                ))}
              </select>
            ) : (
              <input className={icls()} placeholder={addressLabels(shipping.country).region} value={shipping.state}
                onChange={e => setShipping(p => ({ ...p, state: e.target.value }))} />
            )}
          </div>
        </div>
      </div>

      {/* ── Payout Info ── */}
      <div className={sec}>
        <p className={head}>Payout / Bank Details</p>
        <p className="text-xs text-gray-400 -mt-2 mb-4">{BANK_REQUIRED_NOTE} Account and routing numbers are digits only (routing number: 9 digits).</p>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className={lbl}>Bank Name *</label>
            <input name="bankName" className={icls(e.bankName?.[0])} placeholder="e.g. Chase Bank" defaultValue={defaults?.bankName} />
            <FE msg={e.bankName?.[0]} />
          </div>
          <div>
            <label className={lbl}>Account Holder Name *</label>
            <input name="bankAccountName" className={icls(e.bankAccountName?.[0])} placeholder="Name on account" defaultValue={defaults?.bankAccountName} />
            <FE msg={e.bankAccountName?.[0]} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className={lbl}>Account Number *</label>
            <input name="bankAccountNumber" inputMode="numeric" autoComplete="off" className={icls(accNumError || e.bankAccountNumber?.[0])} placeholder="Digits only"
              value={accNum} onChange={(e) => onAccNumChange(e.target.value)} />
            <FE msg={e.bankAccountNumber?.[0]} />
          </div>
          <div>
            <label className={lbl}>Confirm Account Number *</label>
            <input inputMode="numeric" autoComplete="off" className={icls(accNumError)} placeholder="Re-enter account number"
              value={confirmAccNum} onChange={(e) => onConfirmChange(e.target.value)} />
            {accNumError && <p className="text-xs text-red-500 mt-1">{accNumError}</p>}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className={lbl}>Routing Number *</label>
            <input name="routingNumber" inputMode="numeric" autoComplete="off" className={icls(e.routingNumber?.[0])} placeholder="9 digits, e.g. 021000021"
              defaultValue={defaults?.routingNumber} />
            <FE msg={e.routingNumber?.[0]} />
          </div>
          <div>
            <label className={lbl}>SWIFT (for International)</label>
            <input name="swiftCode" className={icls()} placeholder="Optional, e.g. CHASUS33" defaultValue={defaults?.swiftCode} />
          </div>
        </div>
        <BankTypeFields
          className="grid grid-cols-2 gap-4" labelClass={lbl} selectClass={icls()} errorClass={icls("x")} errors={e}
          defaultAccountType={defaults?.bankAccountType} defaultOwnership={defaults?.bankOwnershipType}
        />
      </div>

      {/* ── Actions ── */}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending}
          className="px-6 py-2.5 bg-gray-900 text-white text-sm font-medium rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-2">
          {pending && <div className="w-3.5 h-3.5 border-2 border-white/50 border-t-white rounded-full animate-spin" />}
          {pending ? "Saving…" : submitLabel}
        </button>
        <a href={backHref} className="px-4 py-2.5 text-sm text-gray-500 hover:text-gray-700 transition-colors">
          Cancel
        </a>
      </div>
    </form>
  );
}
