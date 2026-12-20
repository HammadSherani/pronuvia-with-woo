// The three consent checkboxes on the public practitioner sign-up page.
// Wording copied exactly from https://login2.pronuvia.com/register/
// (client's Dec 12 file, screenshot of login2's form).

export type ConsentKey = "consentProfessional" | "consentAccountMessages" | "consentMarketing";

export type ConsentPart = string | { text: string; href: string };

export interface SignupConsent {
  key:      ConsentKey;
  required: boolean;
  /** Checkbox label; link parts open in a new tab. */
  label:    ConsentPart[];
  /** Short name for admin pages and exports. */
  adminLabel: string;
}

export const SIGNUP_CONSENTS: SignupConsent[] = [
  {
    key: "consentProfessional",
    required: true,
    label: [
      "I am a licensed healthcare professional, and I have read and agree to the ",
      { text: "Participating Practitioner Terms and Conditions", href: "/terms" },
      ".",
    ],
    adminLabel: "Licensed professional + Practitioner Terms",
  },
  {
    key: "consentAccountMessages",
    required: false,
    label: [
      "I agree to receive account and order messages from Pronuvia, Inc. by email and text message, including account application updates, order confirmations, shipping updates, appointment reminders and replies to my requests. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help.",
    ],
    adminLabel: "Account and order messages",
  },
  {
    key: "consentMarketing",
    required: false,
    label: [
      "I agree to receive marketing messages from Pronuvia, Inc. by email and text message, including special offers, discounts and new product updates. Consent is not a condition of purchase. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help.",
    ],
    adminLabel: "Marketing messages",
  },
];

/** Note shown between the first (required) checkbox and the two optional ones. */
export const SIGNUP_TERMS_NOTE =
  "The Participating Practitioner Terms and Conditions include our website Terms and Conditions plus additional terms for registered practitioner accounts.";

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
