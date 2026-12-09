"use client";

import { useState } from "react";
import { validWebsite, WEBSITE_ERROR } from "@/lib/validations/doctor-rules";
import { validMobilePhone, MOBILE_PHONE_ERROR } from "@/lib/validations/mobile-phone";

/**
 * A field's check as soon as the field is left (the same rule the server
 * applies on save): the error shows under the field right away and goes once
 * the value is fixed. Until the field is checked here, the server's error
 * (after a submit) is shown.
 */
function useFieldCheck(valid: (v: string) => boolean, message: string, serverError?: string) {
  // undefined: not checked here yet; null: checked, fine; string: the error
  const [local, setLocal] = useState<string | null | undefined>(undefined);
  // A new answer from the server (after a submit) wins over the earlier check here
  const [seen, setSeen] = useState(serverError);
  if (seen !== serverError) { setSeen(serverError); setLocal(undefined); }
  return {
    error: local === undefined ? serverError : local ?? undefined,
    onBlur:   (e: React.FocusEvent<HTMLInputElement>) => setLocal(valid(e.target.value) ? null : message),
    // Fixed while typing: the error goes (a new one only shows on leaving the field)
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => { if (local && valid(e.target.value)) setLocal(null); },
  };
}

/** The Website field. */
export function useWebsiteCheck(serverError?: string) {
  return useFieldCheck(validWebsite, WEBSITE_ERROR, serverError);
}

/** The optional Mobile Phone Number field (+ and numbers only). */
export function useMobilePhoneCheck(serverError?: string) {
  return useFieldCheck(validMobilePhone, MOBILE_PHONE_ERROR, serverError);
}
