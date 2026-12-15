import { LegalPageView } from "@/components/website/legal-page";
import { PRIVACY_PAGE } from "@/lib/content/privacy-policy";

export const metadata = { title: "Privacy Policy – Pronuvia" };

export default function PrivacyPolicyPage() {
  return <LegalPageView page={PRIVACY_PAGE} />;
}
