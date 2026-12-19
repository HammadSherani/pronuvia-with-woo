// The three consent checkboxes on the public practitioner sign-up page.
// Wording, links and notes must match https://login2.pronuvia.com/register/
// exactly (client's Dec 12 file).
//
// TODO(wording): the texts below are placeholders until the exact wording
// from login2's register page is pasted in. Do not merge with placeholders.

export type ConsentKey = "consentProfessional" | "consentAccountMessages" | "consentMarketing";

export type ConsentPart = string | { text: string; href: string };

export interface SignupConsent {
  key:      ConsentKey;
  required: boolean;
  /** Checkbox label; link parts open in a new tab. */
  label:    ConsentPart[];
  /** Small note shown under the label, if any. */
  note?:    string;
  /** Short name for admin pages and exports. */
  adminLabel: string;
}

export const SIGNUP_CONSENTS: SignupConsent[] = [
  {
    key: "consentProfessional",
    required: true,
    label: [
      "[PLACEHOLDER: licensed healthcare professional text] ",
      { text: "Participating Practitioner Terms and Conditions", href: "/terms" },
    ],
    adminLabel: "Licensed professional + Practitioner Terms",
  },
  {
    key: "consentAccountMessages",
    required: false,
    label: ["[PLACEHOLDER: account and order messages text]"],
    adminLabel: "Account and order messages",
  },
  {
    key: "consentMarketing",
    required: false,
    label: ["[PLACEHOLDER: marketing messages text]"],
    adminLabel: "Marketing messages",
  },
];

/** Links shown under the Submit button. */
export const SIGNUP_FOOTER_LINKS = [
  { text: "Privacy Policy", href: "/privacy-policy" },
  { text: "Participating Practitioner Terms and Conditions", href: "/terms" },
];

export const REQUIRED_CONSENT_ERROR = "Please confirm the first checkbox to sign up.";

type ConsentRecord = Partial<Record<ConsentKey, boolean | null>> & { consentAt?: Date | null };

/**
 * The three answers as admin rows. A doctor who never saw the checkboxes
 * (signed up before them, or added by admin / a Medical Rep) shows "Not asked".
 */
export function consentRows(p: ConsentRecord, formatDate: (d: Date) => string): { label: string; value: string }[] {
  const asked = !!p.consentAt;
  const answer = (v: boolean | null | undefined) => (!asked || v == null ? "Not asked" : v ? "Yes" : "No");
  return [
    ...SIGNUP_CONSENTS.map((c) => ({ label: c.adminLabel, value: answer(p[c.key]) })),
    { label: "Consent date (sign-up)", value: p.consentAt ? formatDate(p.consentAt) : "Not asked" },
  ];
}

export const CONSENT_SELECT = {
  consentProfessional: true, consentAccountMessages: true, consentMarketing: true, consentAt: true,
} as const;
