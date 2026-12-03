import React from "react";
import Link from "next/link";
import { BrandLogo } from "@/components/ui/brand-logo";
import { LandingFooter } from "@/components/marketing/landing-footer";

export interface LegalSection {
  id: string;
  title: string;
  body: React.ReactNode;
}

interface LegalDocumentProps {
  activePath: "/terms" | "/privacy" | "/refunds" | "/acceptable-use";
  eyebrow: string;
  title: string;
  summary: string;
  lastUpdated: string;
  sections: LegalSection[];
}

const LEGAL_NAV = [
  { href: "/terms", label: "Terms of Service" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/refunds", label: "Refund Policy" },
  { href: "/acceptable-use", label: "Acceptable Use" },
] as const;

export function LegalDocument({
  activePath,
  eyebrow,
  title,
  summary,
  lastUpdated,
  sections,
}: LegalDocumentProps) {
  return (
    <div className="min-h-screen bg-[#050510] text-white relative selection:bg-cyan-500 selection:text-black">
      {/* Topbar */}
      <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-[#050510]/85 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <BrandLogo size="sm" href="/" priority />

          <nav
            aria-label="Legal navigation"
            className="hidden md:flex items-center space-x-6 text-xs font-medium"
          >
            {LEGAL_NAV.map((item) => {
              const isActive = item.href === activePath;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={
                    isActive
                      ? "text-cyan-400 font-semibold"
                      : "text-zinc-400 hover:text-white transition-colors"
                  }
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center space-x-3 font-mono text-xs">
            <Link
              href="/pricing"
              className="hidden sm:inline-block px-3 py-1.5 rounded-lg border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-white transition-colors"
            >
              Pricing
            </Link>
            <Link
              href="/dashboard"
              className="px-4 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-black font-bold transition-all shadow-[0_0_15px_rgba(6,182,212,0.3)]"
            >
              Console →
            </Link>
          </div>
        </div>
      </header>

      <main className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 py-12 sm:py-16">
        {/* Mobile legal tabs */}
        <div className="flex md:hidden flex-wrap gap-2 mb-8">
          {LEGAL_NAV.map((item) => {
            const isActive = item.href === activePath;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono border transition-colors ${
                  isActive
                    ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-300 font-bold"
                    : "border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-white"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </div>

        {/* Document Header */}
        <div className="pb-8 border-b border-white/10">
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-mono font-bold uppercase tracking-wider bg-cyan-500/10 border border-cyan-500/30 text-cyan-300">
              {eyebrow}
            </span>
            <span className="text-xs font-mono text-zinc-400">
              Last updated: {lastUpdated}
            </span>
          </div>

          <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-white mb-4">
            {title}
          </h1>
          <p className="text-sm sm:text-base text-zinc-300 leading-relaxed max-w-3xl">
            {summary}
          </p>
        </div>

        {/* Body Grid: TOC + Sections */}
        <div className="mt-10 grid grid-cols-1 lg:grid-cols-12 gap-10">
          <aside className="lg:col-span-4">
            <div className="lg:sticky lg:top-24 p-5 rounded-2xl border border-white/10 bg-zinc-950/70 backdrop-blur-md">
              <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-400 mb-3">
                On this page
              </h2>
              <ol className="space-y-2 text-xs">
                {sections.map((section, idx) => (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      className="text-zinc-300 hover:text-cyan-400 transition-colors flex items-baseline gap-2"
                    >
                      <span className="font-mono text-[11px] text-zinc-500">
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                      <span>{section.title}</span>
                    </a>
                  </li>
                ))}
              </ol>

              <div className="mt-6 pt-4 border-t border-white/10 text-xs text-zinc-400 space-y-1.5">
                <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  Questions?
                </div>
                <div>
                  <a
                    href="mailto:support@syncbay.app"
                    className="text-cyan-400 hover:text-cyan-300 transition-colors"
                  >
                    support@syncbay.app
                  </a>
                </div>
                <div>
                  <a
                    href="mailto:admin@syncbay.app"
                    className="text-zinc-300 hover:text-white transition-colors"
                  >
                    admin@syncbay.app
                  </a>
                </div>
              </div>
            </div>
          </aside>

          <article className="lg:col-span-8 space-y-10">
            {sections.map((section, idx) => (
              <section
                key={section.id}
                id={section.id}
                className="scroll-mt-24 space-y-3"
              >
                <h2 className="text-xl font-bold text-white flex items-baseline gap-2.5">
                  <span className="font-mono text-xs text-cyan-400">
                    {String(idx + 1).padStart(2, "0")}.
                  </span>
                  <span>{section.title}</span>
                </h2>
                <div className="text-sm text-zinc-300 leading-7 space-y-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-2 [&_a]:text-cyan-400 [&_a]:underline [&_a]:underline-offset-2 hover:[&_a]:text-cyan-300 [&_strong]:text-white">
                  {section.body}
                </div>
              </section>
            ))}
          </article>
        </div>
      </main>

      <LandingFooter />
    </div>
  );
}
