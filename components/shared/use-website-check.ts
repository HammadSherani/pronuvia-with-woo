"use client";

import { useState } from "react";
import { validWebsite, WEBSITE_ERROR } from "@/lib/validations/doctor-rules";

/**
 * The Website field's check as soon as the field is left (the same rule the
 * server applies on save): the error shows under the field right away and
 * goes once the value is fixed. Until the field is checked here, the
 * server's error (after a submit) is shown.
 */
export function useWebsiteCheck(serverError?: string) {
  // undefined: not checked here yet; null: checked, fine; string: the error
  const [local, setLocal] = useState<string | null | undefined>(undefined);
  return {
    error: local === undefined ? serverError : local ?? undefined,
    onBlur:   (e: React.FocusEvent<HTMLInputElement>) => setLocal(validWebsite(e.target.value) ? null : WEBSITE_ERROR),
    // Fixed while typing: the error goes (a new one only shows on leaving the field)
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => { if (local && validWebsite(e.target.value)) setLocal(null); },
  };
}
