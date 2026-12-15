import { permanentRedirect } from "next/navigation";

// Short address for the Privacy Policy
export default function PrivacyPage() {
  permanentRedirect("/privacy-policy");
}
