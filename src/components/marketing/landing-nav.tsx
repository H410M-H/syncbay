"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { BrandLogo } from "@/components/ui/brand-logo";

const NAV_LINKS = [
  { href: "/#services", label: "Featured Services" },
  { href: "/#workflow", label: "How It Works" },
  { href: "/compare", label: "Compare" },
  { href: "/templates", label: "Templates" },
  { href: "/docs", label: "Docs" },
  { href: "/enterprise", label: "Teams" },
  { href: "/roadmap", label: "R&D Roadmap" },
  { href: "/pricing", label: "Pricing", accent: true },
  { href: "/#faq", label: "FAQ" },
] as const;

const ctaStyle: React.CSSProperties = {
  background: "linear-gradient(135deg, #06B6D4, #3B82F6)",
  // Dark text on the bright cyan/blue gradient: white or cyan text fails
  // WCAG AA contrast here, near-black passes on both gradient stops.
  color: "#050510",
  boxShadow: "0 0 20px rgba(6,182,212,0.35)",
};

/**
 * Shared landing navigation for the homepage and every public sub-page.
 * Sticky so it stays visible while scrolling.
 */
export function LandingNav() {
  const [sessionUser, setSessionUser] = useState<{ name?: string | null; email?: string | null } | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    fetch("/api/auth/session")
      .then((r) => r.json())
      .then((data) => {
        if (data?.user) setSessionUser(data.user);
      })
      .catch(() => null);
  }, []);

  return (
    <header
      className="sticky top-0 z-50"
      style={{
        borderBottom: "1px solid rgba(6,182,212,0.25)",
        background: "transparent",
        textShadow: "0 1px 8px rgba(0,0,0,0.9), 0 0 2px rgba(0,0,0,0.9)",
      }}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <BrandLogo size="md" href="/" priority />

        <nav aria-label="Primary" className="hidden lg:flex items-center space-x-7 text-xs font-semibold" style={{ color: "#94a3b8" }}>
          {NAV_LINKS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="hover:text-white transition-colors"
              style={"accent" in item && item.accent ? { color: "#38bdf8", fontWeight: 700 } : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="hidden sm:flex items-center space-x-3 font-mono text-xs">
          {sessionUser ? (
            <Link
              href="/dashboard"
              className="px-4 py-2 rounded-xl font-bold transition-all text-xs hover:scale-105"
              style={ctaStyle}
            >
              Console Dashboard →
            </Link>
          ) : (
            <>
              <Link
                href="/auth/signin"
                className="px-3.5 py-2 rounded-xl transition-all font-semibold hover:border-cyan-400 text-xs"
                style={{
                  border: "1px solid rgba(255,255,255,0.18)",
                  color: "#e2e8f0",
                  background: "rgba(255,255,255,0.04)",
                }}
              >
                Sign In
              </Link>
              <Link
                href="/auth/signin"
                className="px-4 py-2 rounded-xl font-bold transition-all hover:scale-105 shadow-lg text-xs"
                style={ctaStyle}
              >
                Start Deploying
              </Link>
            </>
          )}
        </div>

        <div className="flex items-center lg:hidden">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="flex items-center justify-center p-2 rounded-lg text-slate-300 hover:text-white"
            style={{ minWidth: "44px", minHeight: "44px" }}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
          >
            <span style={{ fontSize: "1.35rem" }}>{mobileMenuOpen ? "✕" : "☰"}</span>
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(8px)" }}
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="fixed inset-y-0 right-0 w-full max-w-xs flex flex-col p-6 shadow-2xl"
            style={{
              background: "rgba(10, 10, 26, 0.16)", backdropFilter: "blur(18px) saturate(1.3)", WebkitBackdropFilter: "blur(18px) saturate(1.3)",
              borderLeft: "1px solid rgba(6, 182, 212, 0.3)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-white/10">
              <BrandLogo size="sm" href="/" />
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-center text-slate-400 hover:text-white text-xl"
                style={{ minWidth: "44px", minHeight: "44px" }}
                aria-label="Close menu"
              >
                ✕
              </button>
            </div>

            <nav aria-label="Mobile" className="flex flex-col space-y-1 mt-4 overflow-y-auto flex-1">
              {NAV_LINKS.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center px-4 rounded-lg text-sm font-semibold text-slate-300 hover:text-cyan-400 hover:bg-white/5 transition-colors"
                  style={{ minHeight: "44px" }}
                >
                  {item.label}
                </Link>
              ))}
            </nav>

            <div className="pt-4 border-t border-white/10 flex flex-col gap-2 mt-auto">
              {sessionUser ? (
                <Link
                  href="/dashboard"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center justify-center rounded-xl font-bold text-sm shadow-lg"
                  style={{ minHeight: "44px", ...ctaStyle }}
                >
                  Console Dashboard →
                </Link>
              ) : (
                <>
                  <Link
                    href="/auth/signin"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-center rounded-xl font-semibold text-sm border border-white/20 text-slate-200 hover:border-cyan-400"
                    style={{ minHeight: "44px" }}
                  >
                    Sign In
                  </Link>
                  <Link
                    href="/auth/signin"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-center rounded-xl font-bold text-sm shadow-lg"
                    style={{ minHeight: "44px", ...ctaStyle }}
                  >
                    Start Deploying
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
