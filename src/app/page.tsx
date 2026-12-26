"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { LandingHero } from "@/components/marketing/landing-hero";
import { FeaturedServices } from "@/components/marketing/featured-services";
import { HowItWorks } from "@/components/marketing/how-it-works";
import { CliManifestShowcase } from "@/components/marketing/cli-manifest-showcase";
import { GeoLatencyWidget } from "@/components/marketing/geo-latency-widget";
import { ComparisonTable } from "@/components/marketing/comparison-table";
import { TemplatesCatalog } from "@/components/marketing/templates-catalog";
import { SecurityCompliance } from "@/components/marketing/security-compliance";
import { SocialProof } from "@/components/marketing/social-proof";
import { LandingFaq } from "@/components/marketing/landing-faq";
import { LandingFooter } from "@/components/marketing/landing-footer";
import { BrandLogo } from "@/components/ui/brand-logo";
import { SUBSCRIPTION_PLANS } from "@/lib/billing/pricing";

export default function HomePage() {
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
    <div
      className="min-h-screen relative selection:bg-cyan-500/30 selection:text-white"
      style={{ background: "transparent", color: "#f1f5f9" }}
    >
      {/* Navigation Bar with Glassmorphic 3D Bevel */}
      <header
        className="sticky top-0 z-50"
        style={{
          borderBottom: "1px solid rgba(6,182,212,0.25)",
          background: "rgba(8,8,18,0.85)",
          backdropFilter: "blur(20px) saturate(1.5)",
          WebkitBackdropFilter: "blur(20px) saturate(1.5)",
          boxShadow: "0 4px 30px rgba(0,0,0,0.5)",
        }}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <BrandLogo size="md" href="/" priority />

          {/* Desktop Nav Links */}
          <nav className="hidden lg:flex items-center space-x-7 text-xs font-semibold" style={{ color: "#94a3b8" }}>
            <a href="#services" className="hover:text-white transition-colors">
              Featured Services
            </a>
            <a href="#workflow" className="hover:text-white transition-colors">
              How It Works
            </a>
            <a href="#cli-manifest" className="hover:text-white transition-colors">
              Developer CLI
            </a>
            <a href="#latency" className="hover:text-white transition-colors">
              Routing
            </a>
            <a href="#comparison" className="hover:text-white transition-colors">
              Compare
            </a>
            <Link href="/templates" className="hover:text-white transition-colors">
              Templates
            </Link>
            <Link href="/enterprise" className="hover:text-white transition-colors">
              Teams
            </Link>
            <Link href="/roadmap" className="hover:text-white transition-colors">
              R&amp;D Roadmap
            </Link>
            <Link href="/pricing" className="font-bold transition-colors hover:text-white" style={{ color: "#38bdf8" }}>
              Pricing
            </Link>
            <a href="#faq" className="hover:text-white transition-colors">
              FAQ
            </a>
          </nav>

          {/* User Auth Buttons */}
          <div className="hidden sm:flex items-center space-x-3 font-mono text-xs">
            {sessionUser ? (
              <Link
                href="/dashboard"
                className="px-4 py-2 rounded-xl font-bold transition-all text-xs hover:scale-105"
                style={{
                  background: "linear-gradient(135deg, #06B6D4, #3B82F6)",
                  color: "#050510",
                  boxShadow: "0 0 20px rgba(6,182,212,0.4)",
                }}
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
                  style={{
                    background: "linear-gradient(135deg, #06B6D4, #3B82F6)",
                    color: "#050510",
                    boxShadow: "0 0 20px rgba(6,182,212,0.35)",
                  }}
                >
                  Start Deploying
                </Link>
              </>
            )}
          </div>

          {/* Mobile Hamburger Toggle Button */}
          <div className="flex items-center lg:hidden">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="flex items-center justify-center p-2 rounded-lg text-slate-300 hover:text-white"
              style={{ minWidth: "44px", minHeight: "44px" }}
              aria-label="Toggle navigation menu"
            >
              <span style={{ fontSize: "1.35rem" }}>{mobileMenuOpen ? "✕" : "☰"}</span>
            </button>
          </div>
        </div>

        {/* Mobile Navigation Drawer Sheet */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-50 lg:hidden"
            style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(8px)" }}
            onClick={() => setMobileMenuOpen(false)}
          >
            <div
              className="fixed inset-y-0 right-0 w-full max-w-xs flex flex-col p-6 shadow-2xl"
              style={{
                background: "rgba(10, 10, 26, 0.98)",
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

              <nav className="flex flex-col space-y-1 mt-4 overflow-y-auto flex-1">
                {[
                  { href: "#services", label: "Featured Services" },
                  { href: "#workflow", label: "How It Works" },
                  { href: "#cli-manifest", label: "Developer CLI" },
                  { href: "#latency", label: "Routing" },
                  { href: "#comparison", label: "Compare" },
                  { href: "/templates", label: "Templates" },
                  { href: "/enterprise", label: "Teams" },
                  { href: "/roadmap", label: "R&D Roadmap" },
                  { href: "/pricing", label: "Pricing" },
                  { href: "#faq", label: "FAQ" },
                ].map((item) => (
                  <a
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center px-4 rounded-lg text-sm font-semibold text-slate-300 hover:text-cyan-400 hover:bg-white/5 transition-colors"
                    style={{ minHeight: "44px" }}
                  >
                    {item.label}
                  </a>
                ))}
              </nav>

              <div className="pt-4 border-t border-white/10 flex flex-col gap-2 mt-auto">
                {sessionUser ? (
                  <Link
                    href="/dashboard"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-center rounded-xl font-bold text-sm shadow-lg text-slate-950"
                    style={{
                      minHeight: "44px",
                      background: "linear-gradient(135deg, #06B6D4, #3B82F6)",
                    }}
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
                      className="flex items-center justify-center rounded-xl font-bold text-sm text-slate-950 shadow-lg"
                      style={{
                        minHeight: "44px",
                        background: "linear-gradient(135deg, #06B6D4, #3B82F6)",
                      }}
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

      {/* Main Sections with Generous Spacing and Proper Padding */}
      <main className="relative z-10">
        {/* 1. 3D Realistic Hero */}
        <div className="border-b border-white/5">
          <LandingHero />
        </div>

        {/* 2. Featured Services (Dedicated Showcase with Filters & Specs) */}
        <div className="border-b border-white/5" style={{ background: "linear-gradient(180deg, rgba(8, 8, 20, 0.4) 0%, rgba(5, 5, 16, 0.8) 100%)" }}>
          <FeaturedServices />
        </div>

        {/* 3. How It Works (3-Step Interactive GitOps Pipeline) */}
        <div className="border-b border-white/5">
          <HowItWorks />
        </div>

        {/* 4. Developer-First CLI & Declarative Manifest Showcase */}
        <div className="border-b border-white/5" style={{ background: "linear-gradient(180deg, rgba(5, 5, 16, 0.8) 0%, rgba(8, 8, 20, 0.4) 100%)" }}>
          <CliManifestShowcase />
        </div>

        {/* 5. Request Routing through Cloudflare */}
        <div id="latency" className="border-b border-white/5 py-24 sm:py-32 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
          <GeoLatencyWidget />
        </div>

        {/* 6. Capability Matrix */}
        <div id="comparison" className="border-b border-white/5 py-24 sm:py-32 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto" style={{ background: "linear-gradient(180deg, rgba(8, 8, 20, 0.4) 0%, rgba(5, 5, 16, 0.8) 100%)" }}>
          <ComparisonTable />
        </div>

        {/* 7. Pricing Preview */}
        <div id="pricing-preview" className="border-b border-white/5 py-24 sm:py-32 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
          <div className="text-center mb-10">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-cyan-500/30 bg-cyan-950/20 text-cyan-400 text-xs font-mono mb-4">
              <span>💳</span>
              <span>Simple Pricing · No Per-Seat Fees</span>
            </div>
            <h2 className="text-3xl sm:text-4xl font-black text-white tracking-tight mb-3">
              Plans for Every Stage
            </h2>
            <p className="text-sm text-zinc-400 max-w-xl mx-auto">
              Start on Free (no included credits; usage is metered and invoiced monthly), scale with usage. Paid plans include credits equal to the plan price, plus managed PostgreSQL, Redis, R2 buckets and health-checked zero-downtime deploys.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 max-w-5xl mx-auto">
            {SUBSCRIPTION_PLANS.filter((p) => ["free", "hobby", "pro", "max"].includes(p.key)).map((p) => ({
              name: p.name,
              price: p.monthlyPriceCents === 0 ? "$0/mo" : `$${p.monthlyPriceCents / 100}/mo`,
              credits: p.includedCreditsCents === 0 ? "No included credits" : `$${p.includedCreditsCents / 100} credits/mo`,
              features: [
                p.maxServices === -1 ? "Unlimited services" : `${p.maxServices} service${p.maxServices > 1 ? "s" : ""}`,
                p.maxMembers === -1 ? "Unlimited members" : `${p.maxMembers} member${p.maxMembers > 1 ? "s" : ""}`,
                p.customDomains ? "Custom domains + TLS" : "syncbay.app subdomain",
              ],
              highlight: p.key === "max",
              badge: p.badge,
            })).map((plan) => (
              <div
                key={plan.name}
                className="rounded-2xl p-6 flex flex-col"
                style={{
                  border: plan.highlight ? "2px solid #06b6d4" : "1px solid rgba(255,255,255,0.08)",
                  background: plan.highlight
                    ? "linear-gradient(to bottom, rgba(8,47,54,0.5), rgba(9,9,18,0.9))"
                    : "rgba(9,9,18,0.5)",
                  boxShadow: plan.highlight ? "0 0 25px rgba(6,182,212,0.15)" : undefined,
                  position: "relative",
                }}
              >
                {plan.badge && (
                  <div
                    className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider"
                    style={{ background: "#06b6d4", color: "#000" }}
                  >
                    {plan.badge}
                  </div>
                )}
                <div className="text-xs font-mono uppercase tracking-widest mb-1" style={{ color: plan.highlight ? "#22d3ee" : "#71717a" }}>
                  {plan.name}
                </div>
                <div className="text-2xl font-black text-white mb-0.5">{plan.price}</div>
                <div className="text-xs text-zinc-400 font-mono mb-4">{plan.credits} included</div>
                <ul className="space-y-1.5 text-xs text-zinc-300 mb-6 flex-1">
                  {plan.features.map((f) => (
                    <li key={f} className="flex gap-2">
                      <span style={{ color: plan.highlight ? "#22d3ee" : "#4ade80" }}>✓</span> {f}
                    </li>
                  ))}
                </ul>
                <Link
                  href="/auth/signin"
                  className="block text-center py-2.5 rounded-xl text-xs font-bold transition-all"
                  style={
                    plan.highlight
                      ? { background: "#06b6d4", color: "#000", boxShadow: "0 0 15px rgba(6,182,212,0.3)" }
                      : { border: "1px solid rgba(255,255,255,0.12)", color: "#e4e4e7", background: "rgba(255,255,255,0.03)" }
                  }
                >
                  Get Started →
                </Link>
              </div>
            ))}
          </div>

          <div className="text-center mt-8">
            <Link href="/pricing" className="text-xs text-cyan-400 hover:text-cyan-300 font-mono transition-colors">
              See full pricing including Team, Enterprise and usage rates →
            </Link>
          </div>
        </div>

        {/* 8. 1-Click Templates Catalog */}
        <div id="templates" className="border-b border-white/5 py-24 sm:py-32 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
          <TemplatesCatalog />
        </div>

        {/* 9. Security */}
        <div className="border-b border-white/5" style={{ background: "linear-gradient(180deg, rgba(5, 5, 16, 0.8) 0%, rgba(8, 8, 20, 0.4) 100%)" }}>
          <SecurityCompliance />
        </div>

        {/* 10. What You Get & Product Constants */}
        <div className="border-b border-white/5">
          <SocialProof />
        </div>

        {/* 11. Frequently Asked Questions */}
        <div className="border-b border-white/5" style={{ background: "linear-gradient(180deg, rgba(8, 8, 20, 0.4) 0%, rgba(5, 5, 16, 0.8) 100%)" }}>
          <LandingFaq />
        </div>

        {/* 12. 3D Realistic Cyber Call to Action */}
        <div className="py-24 sm:py-32 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto">
          <div
            className="relative rounded-3xl p-12 md:p-16 text-center overflow-hidden"
            style={{
              background: "linear-gradient(135deg, rgba(22, 22, 38, 0.95), rgba(10, 10, 20, 0.98))",
              border: "1px solid rgba(6, 182, 212, 0.45)",
              boxShadow: "0 30px 80px -15px rgba(0,0,0,0.9), 0 0 50px rgba(6, 182, 212, 0.2)",
              backdropFilter: "blur(24px)",
            }}
          >
            {/* Background glowing gradients */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: "radial-gradient(circle at 50% 0%, rgba(6,182,212,0.25), transparent 70%)",
              }}
            />

            <div className="relative z-10">
              <div
                className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-bold tracking-wider uppercase mb-6"
                style={{
                  background: "rgba(6, 182, 212, 0.15)",
                  border: "1px solid rgba(6, 182, 212, 0.4)",
                  color: "#38bdf8",
                }}
              >
                <span>⚡ Your Repo · No Card Needed to Sign Up</span>
              </div>

              <h2
                className="text-4xl sm:text-5xl md:text-6xl font-black tracking-tight mb-4 text-white drop-shadow-md"
                style={{ fontFamily: "'Inter', system-ui, sans-serif" }}
              >
                Ready to Ship?
              </h2>
              <p
                className="text-base sm:text-lg max-w-2xl mx-auto mb-10 leading-relaxed font-medium"
                style={{ color: "#cbd5e1" }}
              >
                Connect a GitHub repo or pick a template. Always-on services, managed PostgreSQL, Redis and MySQL,
                health-checked releases and an in-browser shell — billed by usage, with a spending cap you set.
              </p>

              <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
                <Link
                  href="/auth/signin"
                  className="w-full sm:w-auto px-10 py-4 rounded-xl font-black text-sm text-center transition-all duration-200 hover:scale-105 shadow-xl"
                  style={{
                    background: "linear-gradient(135deg, #06B6D4, #3B82F6)",
                    color: "#050510",
                    boxShadow: "0 10px 30px rgba(6,182,212,0.45), inset 0 1px 0 rgba(255,255,255,0.4)",
                  }}
                >
                  🚀 Get Started
                </Link>
                <Link
                  href="/pricing"
                  className="w-full sm:w-auto px-8 py-4 rounded-xl font-bold text-sm text-center transition-all duration-200 hover:border-cyan-400"
                  style={{
                    border: "1px solid rgba(6, 182, 212, 0.4)",
                    background: "rgba(255,255,255,0.06)",
                    color: "#f8fafc",
                  }}
                >
                  View Usage Pricing →
                </Link>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* 13. Comprehensive Detailed Footer */}
      <LandingFooter />

      {/* JSON-LD Structured Data */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            name: "Syncbay",
            applicationCategory: "DeveloperApplication",
            operatingSystem: "Linux (runner hosts), web dashboard",
            url: "https://www.syncbay.app",
            publisher: {
              "@type": "Organization",
              name: "MSNS-DEV",
              url: "https://github.com/MSNS-DEV",
              address: { "@type": "PostalAddress", addressCountry: "PK" },
            },
            description:
              "Hybrid PaaS: deploy GitHub repos to Syncbay runner hosts behind Cloudflare with health-checked zero-downtime releases, managed PostgreSQL, Redis and MySQL, Cloudflare R2 buckets, an in-browser shell and Query Studio. Usage-based billing with spending caps.",
          }),
        }}
      />
    </div>
  );
}
