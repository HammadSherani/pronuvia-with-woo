"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { updatePhysicianBankDetails } from "@/actions/physician/update-profile";
import { updateSalesRepBankDetails } from "@/actions/sales-rep/profile";
import type { UpdateProfileState } from "@/actions/physician/update-profile";
import { useKeepValuesSubmit } from "@/lib/forms/use-keep-values-submit";
import { BankDetailsFields } from "@/components/shared/bank-details-fields";

export function BankNotifyGate({ role }: { role: "PHYSICIAN" | "SALES_REP" }) {
  const router = useRouter();
  const action = role === "PHYSICIAN" ? updatePhysicianBankDetails : updateSalesRepBankDetails;
  const [state, formAction, pending] = useActionState<UpdateProfileState, FormData>(action, undefined);
  // Keeps typed values on screen when the server returns an error
  const submitKeepingValues = useKeepValuesSubmit(formAction);

  const [accountMismatch, setAccountMismatch] = useState(false);

  useEffect(() => {
    if (!state) return;
    if (state.success) {
      toast.success(state.message ?? "Bank details saved.");
      router.refresh();
    } else if (state.errors) {
      const firstError = Object.values(state.errors).flat()[0];
      if (firstError) toast.error(firstError);
    } else if (state.message) {
      toast.error(state.message);
    }
  }, [state, router]);

  const e = state?.errors ?? {};


  return (
    <div className="fixed inset-0 z-[9999] flex items-start justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-8">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 p-8 my-auto">

        {/* Icon */}
        <div className="mx-auto mb-5 flex items-center justify-center w-16 h-16 rounded-full bg-amber-50 border-2 border-amber-200">
          <svg className="w-8 h-8 text-amber-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
        </div>

        <h2 className="text-xl font-bold text-gray-800 mb-2 text-center">Bank Account Required</h2>
        <p className="text-sm text-gray-500 mb-6 leading-relaxed text-center">
          Your commission is ready but we need your bank account details to process your payout.
          Add your bank information below to continue using the portal.
        </p>

        <form onSubmit={submitKeepingValues} className="space-y-4">
          <BankDetailsFields errors={e} required onMismatchChange={setAccountMismatch} />

          <button
            type="submit"
            disabled={pending || accountMismatch}
            className="inline-flex items-center justify-center gap-2 w-full px-6 py-3 bg-[#3DBFA4] hover:bg-[#2ea88f] text-white text-sm font-bold rounded-xl transition-colors disabled:opacity-50"
          >
            {pending && <div className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />}
            {pending ? "Saving…" : "Save Bank Details"}
          </button>
        </form>

        <p className="text-[11px] text-gray-400 mt-4 text-center">
          This prompt will disappear once your bank details are saved.
        </p>
      </div>
    </div>
  );
}
