"use client";

import Link from "next/link";
import Image from "next/image";
import logo from "@/public/assets/logo.png";
import { useState } from "react";

const NAV = [
  { label: "How It Works",      href: "#how-it-works" },
  { label: "The Science",       href: "#the-science" },
  // { label: "Research",          href: "#research" },
  { label: "For Practitioners", href: "#for-practitioners" },
];

function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
}


// "green" = the home page's look (cream bar, dark green button), on the sign-up pages.
// Its menu links go to the home page's sections, which are not on these pages.
export function SiteHeader({ variant, dashboardHref }: { variant?: string; dashboardHref?: string }) {
  const [open, setOpen] = useState(false);
  const green = variant === "green";
  const navHref  = (href: string) => (green ? `/${href}` : href);
  const onNav    = (e: React.MouseEvent, href: string) => { if (!green) { e.preventDefault(); scrollTo(href.replace("#", "")); } };
  const solidBtn = green ? "bg-[#2F4234] hover:bg-[#4F6B55]" : "bg-ink hover:bg-ink/80";

  return (
    <header className={`sticky top-0 z-50 border-b backdrop-blur-md ${green ? "border-[#E2D8C8] bg-[#F7F2EA]/85" : "border-border/60 bg-white/80"}`}>
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-6 lg:px-10">

        {/* Logo */}
        <Link href="/" className="flex items-center">
          <Image src={logo} alt="Pronuvia" width={160} height={50} className="w-auto h-9" />
        </Link>

        {/* Desktop nav */}
        <nav className="hidden items-center gap-8 md:flex">
          {NAV.map(n => (
            <a key={n.label} href={navHref(n.href)}
              onClick={e => onNav(e, n.href)}
              className={`text-sm transition-colors ${green ? "text-[#6F6B62] hover:text-[#2F4234]" : "text-foreground/70 hover:text-ink"}`}>
              {n.label}
            </a>
          ))}
        </nav>

        {/* CTA */}
        <div className="flex items-center gap-3">
          {dashboardHref ? (
            <Link href={dashboardHref}
              className={`hidden md:inline-flex items-center rounded-full px-5 py-2 text-sm font-medium text-white transition-colors ${solidBtn}`}>
              Dashboard
            </Link>
          ) : (
            <Link href="/login"
              className={`hidden md:inline-flex items-center rounded-full px-5 py-2 text-sm font-medium transition-colors ${green ? `${solidBtn} text-white` : "border border-ink/15 text-ink hover:bg-ink hover:text-white"}`}>
               Login
            </Link>
          )}

          {/* Mobile hamburger */}
          <button type="button" onClick={() => setOpen(v => !v)}
            className={`md:hidden inline-flex h-9 w-9 items-center justify-center rounded-full border ${green ? "border-[#E2D8C8] text-[#2F4234]" : "border-border text-ink"}`}>
            <span className={`block h-px w-4 bg-current transition-all ${open ? "rotate-45 translate-y-px shadow-none" : "shadow-[0_-4px_0_currentColor,0_4px_0_currentColor]"}`} />
          </button>
        </div>
      </div>

      {/* Mobile menu */}
      {open && (
        <div className={`md:hidden border-t px-6 py-5 ${green ? "border-[#E2D8C8] bg-[#FBF8F3]" : "border-border bg-white"}`}>
          <div className="flex flex-col gap-4">
            {NAV.map(n => (
              <a key={n.label} href={navHref(n.href)}
                onClick={e => { setOpen(false); onNav(e, n.href); }}
                className={`text-base ${green ? "text-[#6F6B62] hover:text-[#2F4234]" : "text-foreground/80 hover:text-ink"}`}>
                {n.label}
              </a>
            ))}
            {dashboardHref ? (
              <Link href={dashboardHref} onClick={() => setOpen(false)}
                className={`mt-2 w-fit inline-flex items-center rounded-full px-5 py-2 text-sm font-medium text-white ${green ? "bg-[#2F4234]" : "bg-ink"}`}>
                Dashboard
              </Link>
            ) : (
              <Link href="/login" onClick={() => setOpen(false)}
                className={`mt-2 w-fit inline-flex items-center rounded-full px-5 py-2 text-sm font-medium text-white ${green ? "bg-[#2F4234]" : "bg-ink"}`}>
                 Login
              </Link>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
