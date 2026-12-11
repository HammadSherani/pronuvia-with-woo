"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { updateWithdrawRequest } from "@/actions/admin/manage-withdrawals";
import { notifyUserAddBank } from "@/actions/admin/notify-bank";

interface Props {
  requestId: string;
  amount:    number;
  userName:  string;
  userEmail: string;
  period:    string;
  /** PAYOUTS_LOCKED: Approve is off (see lib/withdrawals/lock) */
  locked?:   boolean;
  /** The payout's month is still running: approving asks for an extra tick */
  unfinished?: boolean;
  /** "Commission … less deductions … = …" when deductions are taken off this payout */
  breakdown?: string | null;
  /** The user's bank details: without complete ones there is no Approve, only Notify (as on the payout list) */
  bank?:     "ok" | "partial" | "none";
  userId?:   string;
  userRole?: string;
  /** Already asked to add bank details */
  notified?: boolean;
}

function fmt(n: number) {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function WithdrawalDetailActions({ requestId, amount, userName, userEmail, period, locked = false, unfinished = false, breakdown = null, bank = "ok", userId, userRole, notified = false }: Props) {
  const router = useRouter();
  const [modal, setModal] = useState<"APPROVED" | "REJECTED" | null>(null);
  const [note,  setNote]  = useState("");
  const [busy, start]     = useTransition();
  const [payEarly, setPayEarly] = useState(false);
  const [notifying, startNotify] = useTransition();
  const notify = () => startNotify(async () => {
    if (!userId || (userRole !== "PHYSICIAN" && userRole !== "SALES_REP")) return;
    const res = await notifyUserAddBank(userId, userRole);
    if (res.success) { toast.success(res.message); router.refresh(); }
    else toast.error(res.message);
  });
  const needsTick = modal === "APPROVED" && unfinished && !payEarly;

  const handle = (action: "APPROVED" | "REJECTED") => {
    start(async () => {
      const res = await updateWithdrawRequest(requestId, action, note);
      if (res?.success) {
        toast.success(action === "APPROVED"
          ? `Approved ${fmt(amount)} — email sent to ${userEmail}`
          : "Request rejected.");
        setModal(null);
        router.push("/admin/withdrawals");
      } else {
        toast.error(res?.message ?? "Something went wrong.");
      }
    });
  };

  return (
    <>
      <div className="flex items-center gap-2">
        {bank !== "ok" ? (
          <>
            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-lg"
              title={bank === "partial" ? "Bank details are missing a field or have a wrong account / routing number (digits only, routing 9 digits)" : "No bank details yet"}>
              {bank === "partial" ? "Incomplete bank" : "No bank"}
            </span>
            <button
              type="button"
              onClick={notify}
              disabled={locked || notifying}
              title={locked ? "Payouts are locked" : "Ask the user to add bank details"}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {notifying ? "Sending…" : notified ? "Notify again" : "Notify"}
            </button>
          </>
        ) : (
        <button
          type="button"
          onClick={() => setModal("APPROVED")}
          disabled={locked || amount <= 0}
          title={locked ? "Payouts are locked while the commission data is being checked" : amount <= 0 ? "Deductions are larger than the commission: nothing to pay until new commission covers them" : undefined}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-bold text-white bg-emerald-500 hover:bg-emerald-600 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-emerald-500"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
          Approve
        </button>
        )}
        <button
          type="button"
          onClick={() => setModal("REJECTED")}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-bold text-white bg-red-500 hover:bg-red-600 rounded-lg transition-colors"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
          Reject
        </button>
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h3 className="text-base font-bold text-gray-800 mb-1">
              {modal === "APPROVED" ? "Approve Payout" : "Reject Request"}
            </h3>
            <p className="text-sm text-gray-500 mb-4">
              {modal === "APPROVED"
                ? `Approve ${fmt(amount)} commission payout for ${userName} (${period})?`
                : `Reject the ${fmt(amount)} commission request for ${userName}? Its commission will not be paid now. You can pay it later with Restore on Rejected Payout Requests, or by approving the commission again on the WooCommerce order. Deductions and negative adjustments in it move to the next payout.`}
            </p>
            {breakdown && (
              <div className="bg-red-50 border border-red-200 rounded-xl p-3.5 mb-4 text-xs text-red-700 font-medium">
                {breakdown}. {modal === "APPROVED" ? "The deduction is taken off this payout." : ""}
              </div>
            )}
            {modal === "APPROVED" && unfinished && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 mb-4 text-xs text-amber-800">
                <p className="font-semibold mb-1">Month not finished</p>
                <p className="mb-2.5">{period} is not finished yet. Its orders can still be refunded or cancelled, and more commission can still be approved for it, so it is normally paid after the month ends.</p>
                <label className="flex items-center gap-2 font-semibold cursor-pointer">
                  <input type="checkbox" checked={payEarly} onChange={(e) => setPayEarly(e.target.checked)} className="w-4 h-4 accent-amber-600" />
                  Pay it now anyway
                </label>
              </div>
            )}
            {modal === "APPROVED" && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 mb-4 text-xs text-emerald-700 font-medium">
                The commission in this payout is marked paid and a PDF statement is emailed to {userEmail}
              </div>
            )}
            <div className="mb-5">
              <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">
                {modal === "APPROVED"
                  ? <>Note to {userName} <span className="normal-case font-normal text-gray-400">(optional)</span></>
                  : <>Reason <span className="normal-case font-normal text-gray-400">(optional, only admins see it)</span></>}
              </label>
              {modal === "APPROVED" && (
                <p className="text-[11px] text-gray-400 -mt-1 mb-1.5">
                  {userName} will see this note under Payout Comments in their Payout History.
                </p>
              )}
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder={modal === "APPROVED" ? "e.g. Paid via ACH on Aug 5" : "e.g. Insufficient balance"}
                className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 resize-none focus:outline-none focus:ring-2 focus:ring-gray-900/20"
              />
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => { setModal(null); setNote(""); setPayEarly(false); }}
                disabled={busy}
                className="flex-1 py-2.5 text-sm font-semibold text-gray-500 bg-gray-100 hover:bg-gray-200 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handle(modal)}
                disabled={busy || needsTick}
                title={needsTick ? "Tick \"Pay it now anyway\" first" : undefined}
                className={`flex-1 flex items-center justify-center gap-2 py-2.5 text-sm font-bold text-white rounded-xl disabled:opacity-50 transition-colors ${
                  modal === "APPROVED" ? "bg-emerald-500 hover:bg-emerald-600" : "bg-red-500 hover:bg-red-600"
                }`}
              >
                {busy
                  ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  : modal === "APPROVED" ? "Approve & Send" : "Reject"
                }
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
