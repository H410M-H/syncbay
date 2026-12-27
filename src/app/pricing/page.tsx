"use client";

import React, { useEffect, useState } from "react";
import { LandingFooter } from "@/components/marketing/landing-footer";
import { LandingNav } from "@/components/marketing/landing-nav";
import type { UsageResourceType } from "@prisma/client";
import Link from "next/link";
import { AsciiBackground } from "@/components/ui/ascii-background";
import {
  PRICING_HOURS_PER_MONTH,
  USAGE_RATE_CARD,
  estimateMonthlyServiceCost,
  formatRateDollars,
  SUBSCRIPTION_PLANS,
} from "@/lib/billing/pricing";

/** Resources the hourly metering job records today (src/lib/usage/metering.ts). */
const METERED: UsageResourceType[] = ["CPU_ACTIVE_SECONDS", "MEMORY_GIB_HOURS", "EGRESS_GB"];

export default function PricingPage() {
  // Estimator inputs: one always-on service.
  const [calcVcpu, setCalcVcpu] = useState<number>(0.25);
  const [calcMemGib, setCalcMemGib] = useState<number>(0.5);
  const [calcEgressGb, setCalcEgressGb] = useState<number>(20);
  // Monthly/annual toggle; ?plan=&interval= deep links preselect both.
  const [billingInterval, setBillingInterval] = useState<"monthly" | "annual">("monthly");
  const [highlightPlan, setHighlightPlan] = useState<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const interval = params.get("interval");
    if (interval === "annual" || interval === "monthly") setBillingInterval(interval);
    const plan = params.get("plan");
    if (plan && ["hobby", "pro", "max", "team"].includes(plan)) setHighlightPlan(plan);
  }, []);

  // One shared pure helper (src/lib/billing/pricing.ts), verified against the
  // rate card by tests/verify-pricing-calculator.ts. No rates live on this page.
  const estimate = estimateMonthlyServiceCost({ vcpu: calcVcpu, memoryGib: calcMemGib, egressGb: calcEgressGb });
  const { lineCents, totalCents } = estimate;
  const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

  return (
    <div className="min-h-screen bg-black text-white relative selection:bg-cyan-500 selection:text-black">
      <AsciiBackground theme="cyber" opacity={0.22} density="medium" />

      {/* Navigation Topbar */}
      <LandingNav />

      {/* Main Content */}
      <main id="main-content" className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 py-16 space-y-24">
        {/* Hero Section */}
        <div className="text-center max-w-3xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-cyan-500/30 bg-cyan-950/30 text-cyan-400 text-xs font-mono mb-6">
            <span>💳</span>
            <span>Usage-Based · Spending Caps · Billed via Polar</span>
          </div>

          <h1 className="text-4xl sm:text-6xl font-black text-white tracking-tight font-sans mb-6">
            Pay for What Runs. <br />
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-cyan-400 via-indigo-400 to-fuchsia-400">
              No Per-Seat Fees.
            </span>
          </h1>

          <p className="text-base sm:text-lg text-zinc-400 leading-relaxed font-sans mb-8">
            Syncbay bills by usage from one rate card: compute, memory and network egress, invoiced monthly. Invite members within your plan&apos;s limit at no per-seat charge, and set a spending cap so a busy month never surprises you. Built in Pakistan,
            Syncbay aims to cost less than US providers.
          </p>
        </div>

        {/* ── HOW BILLING WORKS ── */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 font-mono">
          {/* 1. SIGN UP */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 backdrop-blur-xl p-6 flex flex-col justify-between hover:border-zinc-700 transition-colors">
            <div>
              <div className="text-xs uppercase tracking-widest text-zinc-400 mb-1">Sign Up</div>
              <div className="text-3xl font-black text-white font-sans mb-2">No card</div>
              <p className="text-xs text-zinc-400 font-sans leading-relaxed mb-6">
                Create an account with GitHub, Google or email. A card is only needed when you add credits or pay an invoice.
              </p>

              <div className="border-t border-zinc-800/80 pt-6 space-y-3 text-xs text-zinc-300 font-sans">
                <div className="flex items-center gap-2">
                  <span className="text-emerald-400">✓</span> Workspaces with Owner, Admin, Member, Viewer
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-emerald-400">✓</span> No per-seat charge (member limits by plan)
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-emerald-400">✓</span> One-click open-source templates
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-emerald-400">✓</span> Custom domains with TLS (Pro plan and higher)
                </div>
              </div>
            </div>

            <Link
              href="/auth/signin"
              className="mt-8 block text-center py-3 px-4 rounded-xl border border-zinc-700 hover:border-zinc-500 text-white text-xs font-bold transition-colors"
            >
              Create Account
            </Link>
          </div>

          {/* 2. USAGE (HIGHLIGHTED) */}
          <div className="rounded-2xl border-2 border-cyan-500 bg-gradient-to-b from-cyan-950/40 via-zinc-950/90 to-black backdrop-blur-xl p-6 flex flex-col justify-between shadow-[0_0_35px_rgba(6,182,212,0.25)] relative">
            <div className="absolute -top-3 left-1/2 transform -translate-x-1/2 px-3 py-0.5 rounded-full bg-cyan-400 text-black text-[10px] font-black uppercase tracking-wider shadow-md">
              How You Pay
            </div>

            <div>
              <div className="text-xs uppercase tracking-widest text-cyan-400 mb-1">Usage</div>
              <div className="flex items-baseline gap-1 mb-2">
                <span className="text-4xl font-black text-white font-sans">Metered</span>
                <span className="text-xs text-zinc-400">/ hour</span>
              </div>
              <p className="text-xs text-zinc-300 font-sans leading-relaxed mb-6">
                Usage is recorded per service for every completed hour and priced with the rate card below.
              </p>

              <div className="border-t border-cyan-500/30 pt-6 space-y-3 text-xs text-zinc-200 font-sans">
                {METERED.map((type) => (
                  <div key={type} className="flex items-center gap-2">
                    <span className="text-cyan-400">✓</span> {USAGE_RATE_CARD[type].label}: {formatRateDollars(type)} / {USAGE_RATE_CARD[type].unit}
                  </div>
                ))}
                <div className="flex items-center gap-2">
                  <span className="text-cyan-400">✓</span> Prepaid credits are applied first
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-cyan-400">✓</span> Polar invoice/receipt as Merchant of Record
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-cyan-400">✓</span> Paused services stop accruing compute
                </div>
              </div>
            </div>

            <Link
              href="/auth/signin"
              className="mt-8 block text-center py-3.5 px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-black text-xs font-extrabold transition-all shadow-[0_0_20px_rgba(6,182,212,0.4)]"
            >
              Start Deploying →
            </Link>
          </div>

          {/* 3. SPENDING CAPS */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 backdrop-blur-xl p-6 flex flex-col justify-between hover:border-zinc-700 transition-colors">
            <div>
              <div className="text-xs uppercase tracking-widest text-fuchsia-400 mb-1">Spending Cap</div>
              <div className="flex items-baseline gap-1 mb-2">
                <span className="text-4xl font-black text-white font-sans">You set it</span>
              </div>
              <p className="text-xs text-zinc-400 font-sans leading-relaxed mb-6">
                A monthly limit per workspace, checked as usage is recorded.
              </p>

              <div className="border-t border-zinc-800/80 pt-6 space-y-3 text-xs text-zinc-300 font-sans">
                <div className="flex items-center gap-2">
                  <span className="text-fuchsia-400">✓</span> Email to owners and admins at 80%
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-fuchsia-400">✓</span> Running services pause at 100%
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-fuchsia-400">✓</span> Sleeping services do not wake past the cap
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-fuchsia-400">✓</span> Month-to-date usage in the dashboard
                </div>
              </div>
            </div>

            <a
              href="mailto:support@syncbay.app"
              className="mt-8 block text-center py-3 px-4 rounded-xl border border-zinc-700 hover:border-zinc-500 text-white text-xs font-bold transition-colors"
            >
              Questions? Email Us
            </a>
          </div>
        </div>

        {/* ── SUBSCRIPTION PLANS ── */}
        <section id="plans">
          <div className="text-center mb-10">
            <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight">Plans</h2>
            <p className="text-xs sm:text-sm text-zinc-400 mt-2">
              Subscribe for included compute credits equal to the price paid, then pay usage-based rates above your allowance.
              Annual billing is 10x monthly (two months free) and grants the full year of credits up front. Checkout and saved cards are handled by Polar.
            </p>
            <div role="group" aria-label="Billing interval" className="inline-flex mt-6 rounded-full border border-zinc-700 overflow-hidden">
              {(["monthly", "annual"] as const).map((interval) => (
                <button
                  key={interval}
                  type="button"
                  aria-pressed={billingInterval === interval}
                  onClick={() => setBillingInterval(interval)}
                  className="px-5 py-2 text-xs font-bold transition-colors"
                  style={{
                    background: billingInterval === interval ? "#06b6d4" : "transparent",
                    color: billingInterval === interval ? "#000" : "rgb(212,212,216)",
                  }}
                >
                  {interval === "monthly" ? "Monthly" : "Annual · 2 months free"}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {SUBSCRIPTION_PLANS.map((plan) => {
              const isPro = plan.key === "max";
              const isEnterprise = plan.key === "enterprise";
              const priceCents = billingInterval === "annual" ? plan.annualPriceCents : plan.monthlyPriceCents;
              const creditsCents = billingInterval === "annual" ? plan.annualIncludedCreditsCents : plan.includedCreditsCents;
              const priceLabel =
                priceCents === null
                  ? "Custom"
                  : priceCents === 0
                  ? "Free"
                  : `$${(priceCents / 100).toFixed(0)}/${billingInterval === "annual" ? "yr" : "mo"}`;
              const otherLabel =
                plan.monthlyPriceCents !== null && plan.monthlyPriceCents > 0
                  ? billingInterval === "annual"
                    ? `or $${(plan.monthlyPriceCents / 100).toFixed(0)}/mo billed monthly`
                    : `or $${((plan.annualPriceCents ?? 0) / 100).toFixed(0)}/yr billed annually (2 months free)`
                  : null;
              const creditsLabel =
                creditsCents === null
                  ? "Custom credits"
                  : `$${(creditsCents / 100).toFixed(0)} credits/${billingInterval === "annual" ? "yr, granted in full" : "mo"}`;
              const isHighlighted = highlightPlan === plan.key;

              return (
                <div
                  key={plan.key}
                  className="rounded-2xl p-6 flex flex-col justify-between relative"
                  style={{
                    border: isPro || isHighlighted ? "2px solid #06b6d4" : "1px solid rgb(39,39,42)",
                    background: isPro
                      ? "linear-gradient(to bottom, rgba(8,47,54,0.6), rgba(9,9,18,0.95))"
                      : "rgba(9,9,18,0.8)",
                    boxShadow: isPro ? "0 0 30px rgba(6,182,212,0.2)" : undefined,
                  }}
                >
                  {plan.badge && (
                    <div
                      className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider"
                      style={{
                        background: isPro ? "#06b6d4" : "rgb(168,85,247)",
                        color: "#000",
                      }}
                    >
                      {plan.badge}
                    </div>
                  )}

                  <div>
                    <div
                      className="text-xs uppercase tracking-widest font-mono mb-1"
                      style={{ color: isPro ? "#22d3ee" : "rgb(161,161,170)" }}
                    >
                      {plan.name}
                    </div>
                    <div className="text-3xl font-black text-white font-sans mb-1">{priceLabel}</div>
                    <div className="text-xs text-zinc-400 font-mono mb-5">{creditsLabel} included{otherLabel ? ` · ${otherLabel}` : ""}</div>

                    <ul
                      className="space-y-2 text-xs font-sans border-t pt-5"
                      style={{ borderColor: isPro ? "rgba(6,182,212,0.3)" : "rgb(39,39,42)" }}
                    >
                      <li className="flex gap-2 items-start">
                        <span style={{ color: isPro ? "#22d3ee" : "#4ade80" }}>✓</span>
                        <span className="text-zinc-300">
                          {plan.maxServices === null ? "Unlimited services" : plan.maxServices === 1 ? "1 service" : `Up to ${plan.maxServices} services`}
                        </span>
                      </li>
                      <li className="flex gap-2 items-start">
                        <span style={{ color: isPro ? "#22d3ee" : "#4ade80" }}>✓</span>
                        <span className="text-zinc-300">
                          {plan.maxMembers === null ? "Unlimited members" : `${plan.maxMembers} workspace member${plan.maxMembers > 1 ? "s" : ""}`}
                        </span>
                      </li>
                      <li className="flex gap-2 items-start">
                        <span style={{ color: plan.customDomains ? (isPro ? "#22d3ee" : "#4ade80") : "rgb(161,161,170)" }}>
                          {plan.customDomains ? "✓" : "✕"}
                        </span>
                        <span className={plan.customDomains ? "text-zinc-300" : "text-zinc-500"}>Custom domains</span>
                      </li>
                      <li className="flex gap-2 items-start">
                        <span style={{ color: isPro ? "#22d3ee" : "#4ade80" }}>✓</span>
                        <span className="text-zinc-300">{plan.supportLevel} support</span>
                      </li>
                    </ul>
                  </div>

                  <div className="mt-6">
                    {isEnterprise ? (
                      <a
                        href="mailto:sales@syncbay.app"
                        className="block text-center py-3 px-4 rounded-xl text-xs font-bold transition-colors"
                        style={{
                          border: "1px solid rgb(63,63,70)",
                          color: "#f4f4f5",
                          background: "rgba(255,255,255,0.04)",
                        }}
                      >
                        Contact Sales →
                      </a>
                    ) : (
                      <Link
                        href={plan.key === "free" ? "/auth/signin" : `/dashboard/usage?plan=${plan.key}&interval=${billingInterval}`}
                        className="block text-center py-3 px-4 rounded-xl text-xs font-bold transition-all"
                        style={
                          isPro
                            ? {
                                background: "#06b6d4",
                                color: "#000",
                                boxShadow: "0 0 18px rgba(6,182,212,0.4)",
                              }
                            : {
                                border: "1px solid rgb(63,63,70)",
                                color: "#f4f4f5",
                                background: "rgba(255,255,255,0.04)",
                              }
                        }
                      >
                        Get Started →
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <p className="text-center text-xs text-zinc-500 mt-6 font-mono">
            Free includes no credits: usage on the Free plan is metered from the rate card and invoiced monthly, so set a
            spending cap (a $0 cap pauses services once usage accrues) if you want a hard stop. Paid plans include credits
            equal to the plan price. All plans include usage-based billing above included credits · No per-seat fees within
            plan member limits ·{" "}
            <a href="mailto:support@syncbay.app" className="hover:text-zinc-300 underline underline-offset-2">
              Questions?
            </a>
          </p>
        </section>

        {/* ── RATE CARD ── */}
        <section id="rates" className="rounded-3xl border border-zinc-800 bg-zinc-950/90 p-8 sm:p-12">
          <div className="max-w-3xl mb-8">
            <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight">Rate Card</h2>
            <p className="text-xs sm:text-sm text-zinc-400 mt-2">
              The same rates power invoices, spending caps and the usage page. Rows marked “metered” are recorded today.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono" style={{ minWidth: "520px" }}>
              <thead>
                <tr className="border-b border-zinc-800 text-zinc-400 uppercase">
                  <th className="py-3 pr-4">Resource</th>
                  <th className="py-3 pr-4">Price</th>
                  <th className="py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(USAGE_RATE_CARD) as UsageResourceType[]).map((type) => (
                  <tr key={type} className="border-b border-zinc-900">
                    <td className="py-3 pr-4 text-zinc-200">{USAGE_RATE_CARD[type].label}</td>
                    <td className="py-3 pr-4 text-cyan-300 font-bold">
                      {formatRateDollars(type)} / {USAGE_RATE_CARD[type].unit}
                    </td>
                    <td className="py-3 text-zinc-400">{METERED.includes(type) ? "Metered" : "Not metered yet"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* ── COST ESTIMATOR ── */}
        <section id="calculator" className="rounded-3xl border border-zinc-800 bg-zinc-950/90 p-8 sm:p-12">
          <div className="max-w-3xl mb-10">
            <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
              Cost Estimator
            </h2>
            <p className="text-xs sm:text-sm text-zinc-400 mt-2">
              Estimate one always-on service for a {PRICING_HOURS_PER_MONTH}-hour month with the rate card above. Your bill
              follows what your service actually uses.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
            {/* Sliders */}
            <div className="space-y-6 font-mono text-xs">
              <div>
                <div className="flex justify-between text-zinc-300 mb-2">
                  <span>Average active vCPU:</span>
                  <strong className="text-cyan-400 text-sm font-sans">{calcVcpu.toFixed(2)} vCPU</strong>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={2}
                  step={0.05}
                  value={calcVcpu}
                  onChange={(e) => setCalcVcpu(parseFloat(e.target.value))}
                  className="w-full accent-cyan-400 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-zinc-500 mt-1">
                  <span>0.05 vCPU</span>
                  <span>2 vCPU</span>
                </div>
              </div>

              <div>
                <div className="flex justify-between text-zinc-300 mb-2">
                  <span>Memory:</span>
                  <strong className="text-cyan-400 text-sm font-sans">{calcMemGib.toFixed(2)} GiB</strong>
                </div>
                <input
                  type="range"
                  min={0.125}
                  max={4}
                  step={0.125}
                  value={calcMemGib}
                  onChange={(e) => setCalcMemGib(parseFloat(e.target.value))}
                  className="w-full accent-cyan-400 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-zinc-500 mt-1">
                  <span>0.125 GiB</span>
                  <span>4 GiB</span>
                </div>
              </div>

              <div>
                <div className="flex justify-between text-zinc-300 mb-2">
                  <span>Monthly Network Egress:</span>
                  <strong className="text-cyan-400 text-sm font-sans">{calcEgressGb} GB</strong>
                </div>
                <input
                  type="range"
                  min={0}
                  max={500}
                  step={5}
                  value={calcEgressGb}
                  onChange={(e) => setCalcEgressGb(parseInt(e.target.value, 10))}
                  className="w-full accent-cyan-400 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-zinc-500 mt-1">
                  <span>0 GB</span>
                  <span>500 GB</span>
                </div>
              </div>
            </div>

            {/* Estimate Output */}
            <div className="p-8 rounded-2xl border border-cyan-500/30 bg-cyan-950/20 backdrop-blur-xl space-y-6">
              <div className="grid grid-cols-3 gap-4 text-center">
                {METERED.map((type) => (
                  <div key={type} className="p-3 rounded-xl bg-zinc-900/80 border border-zinc-800">
                    <div className="text-[10px] uppercase text-zinc-400 font-mono mb-1">{USAGE_RATE_CARD[type].unit}</div>
                    <div className="text-xl font-extrabold text-cyan-300 font-sans">{dollars(lineCents[type as keyof typeof lineCents])}</div>
                    <div className="text-[10px] text-zinc-500">/ mo</div>
                  </div>
                ))}
              </div>

              <div className="p-4 rounded-xl bg-emerald-950/30 border border-emerald-500/40 text-center">
                <div className="text-xs text-emerald-300 font-mono font-bold mb-1">
                  Estimated monthly total:
                </div>
                <div className="text-3xl font-black text-emerald-400 font-sans">
                  {dollars(totalCents)} / month
                </div>
                <div className="text-[11px] text-zinc-400 mt-1 font-sans">
                  {estimate.cpuSeconds.toLocaleString("en-US")} vCPU-seconds · {estimate.memoryGibHours.toLocaleString("en-US")}{" "}
                  GiB-hours · {estimate.egressGb.toLocaleString("en-US")} GB egress over {estimate.hoursPerMonth} hours.
                  Computed with the same function invoices use; each line is rounded to whole cents.
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── WHO BUILDS SYNCBAY ── */}
        <section id="about" className="rounded-3xl border border-zinc-800 bg-zinc-950/90 p-8 sm:p-12 relative overflow-hidden">
          <div className="absolute right-0 top-0 bottom-0 w-1/3 bg-gradient-to-l from-cyan-950/20 to-transparent pointer-events-none" />

          <div className="max-w-2xl relative z-10">
            <div className="flex items-center gap-2 text-xs font-mono text-cyan-400 mb-4">
              <span className="text-xl">🇵🇰</span>
              <span className="font-bold uppercase tracking-wider">Who Builds Syncbay</span>
            </div>

            <h2 className="text-3xl font-black text-white tracking-tight mb-4 font-sans">
              Built in Pakistan by MSNS-DEV
            </h2>

            <p className="text-sm text-zinc-300 leading-relaxed font-sans mb-6">
              Syncbay is built by <strong>MSNS-DEV</strong>, a team in Pakistan. We aim to offer lower prices than US
              providers while keeping the platform honest: the rates on this page are the rates on your invoice.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs font-mono">
              <div className="p-4 rounded-xl bg-zinc-900/80 border border-zinc-800">
                <div className="text-zinc-500 uppercase text-[10px] mb-1">Open Source Templates</div>
                <a href="https://github.com/MSNS-DEV" target="_blank" rel="noreferrer" className="text-white font-bold hover:text-cyan-300">
                  github.com/MSNS-DEV ↗
                </a>
                <div className="text-zinc-400">Starter apps with syncbay.json</div>
              </div>

              <div className="p-4 rounded-xl bg-zinc-900/80 border border-zinc-800">
                <div className="text-zinc-500 uppercase text-[10px] mb-1">Contact</div>
                <a href="mailto:support@syncbay.app" className="text-white font-bold hover:text-cyan-300">
                  support@syncbay.app
                </a>
                <div className="text-zinc-400">Billing and account questions</div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <LandingFooter />
    </div>
  );
}
