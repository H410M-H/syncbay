"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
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

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMobileMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener("keydown", onKey); };
  }, [mobileMenuOpen]);

  return (
    <header
      className="sticky top-0 z-50"
      style={{
        borderBottom: "1px solid rgba(6,182,212,0.25)",
        background: "rgba(8,8,18,0.18)",
        backdropFilter: "blur(20px) saturate(1.5)",
        WebkitBackdropFilter: "blur(20px) saturate(1.5)",
        boxShadow: "0 4px 30px rgba(0,0,0,0.5)",
      }}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 xl:px-6 h-16 flex items-center justify-between gap-4 xl:gap-6">
        <div className="shrink-0 whitespace-nowrap">
          <BrandLogo size="md" href="/" priority />
        </div>

        <nav aria-label="Primary" className="hidden min-[1200px]:flex flex-nowrap items-center gap-4 2xl:gap-6 text-xs font-semibold" style={{ color: "#94a3b8" }}>
          {NAV_LINKS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="whitespace-nowrap px-1 py-2 hover:text-white transition-colors"
              style={"accent" in item && item.accent ? { color: "#38bdf8", fontWeight: 700 } : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="hidden sm:flex shrink-0 flex-nowrap items-center gap-3 font-mono text-xs">
          {sessionUser ? (
            <Link
              href="/dashboard"
              className="whitespace-nowrap px-4 py-2 rounded-xl font-bold transition-all text-xs hover:scale-105"
              style={ctaStyle}
            >
              Console Dashboard →
            </Link>
          ) : (
            <>
              <Link
                href="/auth/signin"
                className="whitespace-nowrap px-3.5 py-2 rounded-xl transition-all font-semibold hover:border-cyan-400 text-xs"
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
                className="whitespace-nowrap px-4 py-2 rounded-xl font-bold transition-all hover:scale-105 shadow-lg text-xs"
                style={ctaStyle}
              >
                Start Deploying
              </Link>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center min-[1200px]:hidden">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="flex items-center justify-center p-2 rounded-lg text-slate-300 hover:text-white"
            style={{ minWidth: "44px", minHeight: "44px", background: "transparent", border: "none", cursor: "pointer", color: "#e2e8f0" }}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
          >
            <span style={{ fontSize: "1.35rem" }}>{mobileMenuOpen ? "✕" : "☰"}</span>
          </button>
        </div>
      </div>

      {mobileMenuOpen && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 min-[1200px]:hidden"
          style={{ zIndex: 1000, background: "rgba(0,0,0,0.55)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }}
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="fixed inset-y-0 right-0 w-full max-w-xs flex flex-col p-6 shadow-2xl"
            style={{
              background: "rgba(10, 10, 26, 0.78)",
              backdropFilter: "blur(24px) saturate(1.4)",
              WebkitBackdropFilter: "blur(24px) saturate(1.4)",
              borderLeft: "1px solid rgba(6, 182, 212, 0.3)",
              height: "100dvh",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-white/10">
              <BrandLogo size="sm" href="/" />
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-center text-slate-400 hover:text-white text-xl"
                style={{ minWidth: "44px", minHeight: "44px", background: "transparent", border: "none", cursor: "pointer", color: "#e2e8f0" }}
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
                  className="flex items-center px-4 rounded-lg font-semibold hover:bg-white/5 transition-colors"
                  style={{ minHeight: "48px", color: "accent" in item && item.accent ? "#38bdf8" : "#e2e8f0", fontSize: "15px" }}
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
                  style={{ height: "48px", width: "100%", fontSize: "14px", ...ctaStyle }}
                >
                  Console Dashboard →
                </Link>
              ) : (
                <>
                  <Link
                    href="/auth/signin"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-center rounded-xl font-semibold text-sm border border-white/20 text-slate-200 hover:border-cyan-400"
                    style={{ height: "48px", width: "100%", fontSize: "14px" }}
                  >
                    Sign In
                  </Link>
                  <Link
                    href="/auth/signin"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-center rounded-xl font-bold text-sm shadow-lg"
                    style={{ height: "48px", width: "100%", fontSize: "14px", ...ctaStyle }}
                  >
                    Start Deploying
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </header>
  );
}
