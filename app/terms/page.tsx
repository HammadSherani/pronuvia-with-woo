import { LegalPageView } from "@/components/website/legal-page";
import { TERMS_PAGE } from "@/lib/content/terms";

export const metadata = { title: "Participating Practitioner Terms and Conditions – Pronuvia" };

export default function TermsPage() {
  return <LegalPageView page={TERMS_PAGE} />;
}
