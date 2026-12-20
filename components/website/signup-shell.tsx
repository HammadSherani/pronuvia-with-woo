import { DM_Sans } from "next/font/google";
import { SiteHeaderWrapper as SiteHeader } from "./site-header-wrapper";
import { SiteFooter } from "./site-footer";

// Page around the practitioner sign-up form, in the home page's green "wellness"
// look (colours from wellness/wellness-landing.css). Used by /account (logged
// out) and /partnering-physician.

const dmSans = DM_Sans({ subsets: ["latin"], weight: ["400", "500", "600"] });

export function SignupShell({ eyebrow, title, lead, children }: {
  eyebrow?: string; title: string; lead: string; children: React.ReactNode;
}) {
  return (
    <div className={`${dmSans.className} bg-[#F7F2EA] text-[#2A2A26]`}>
      <SiteHeader variant="green" />
      <main className="py-14 px-4 sm:px-6">
        <div className="max-w-3xl mx-auto group">
          <div className="text-center mb-10">
            {eyebrow && (
              <p className="text-xs font-semibold tracking-[0.18em] text-[#4F6B55] uppercase mb-3">{eyebrow}</p>
            )}
            <h1 className="text-4xl lg:text-5xl font-normal tracking-tight text-[#2F4234] mb-4"
              style={{ fontFamily: "var(--font-display), Georgia, serif" }}>
              {title}
            </h1>
            {/* Hidden once the form is submitted (its success message is shown) */}
            <p className="text-base text-[#6F6B62] max-w-lg mx-auto leading-relaxed group-has-[[data-registered]]:hidden">
              {lead}
            </p>
          </div>
          <div className="bg-[#FBF8F3] rounded-[32px] border border-[#E2D8C8] p-6 sm:p-8">
            {children}
          </div>
        </div>
      </main>
      <SiteFooter variant="green" />
    </div>
  );
}
