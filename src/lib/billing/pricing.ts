/**
 * Syncbay usage rate card: the single source of truth for usage prices.
 * Used by monthly invoicing (invoicing.ts), month-to-date estimates and
 * spending caps (src/lib/usage/metering.ts → metrics.workspaceUsage), and the
 * usage dashboard. Browser-safe (type-only Prisma import).
 */

import type { UsageResourceType } from "@prisma/client";

export const USAGE_RATE_CARD: Record<UsageResourceType, { cents: number; unit: string; label: string }> = {
  CPU_ACTIVE_SECONDS: { cents: 0.002, unit: "vCPU-second", label: "Compute (active vCPU seconds)" },
  MEMORY_GIB_HOURS: { cents: 0.5, unit: "GiB-hour", label: "Memory (GiB-hours)" },
  DISK_GB_HOURS: { cents: 0.01, unit: "GB-hour", label: "Disk (GB-hours)" },
  EGRESS_GB: { cents: 9, unit: "GB", label: "Network egress (GB)" },
  DB_STORAGE_GB: { cents: 2, unit: "GB", label: "Managed database storage (GB)" },
  BUCKET_STORAGE_GB: { cents: 1.5, unit: "GB", label: "Object storage (GB)" },
};

/** Cents per unit, by resource type. */
export const USAGE_RATES_CENTS = Object.fromEntries(
  Object.entries(USAGE_RATE_CARD).map(([type, rate]) => [type, rate.cents])
) as Record<UsageResourceType, number>;

/** Rate in US dollars per unit, formatted for display (e.g. "$0.00002"). */
export function formatRateDollars(type: UsageResourceType): string {
  return `$${+(USAGE_RATE_CARD[type].cents / 100).toPrecision(6)}`;
}

export interface PricedLine {
  resourceType: string;
  label: string;
  quantity: number;
  unit: string;
  rateCents: number;
  amountCents: number;
}

/** Prices aggregated usage. Each line is rounded to whole cents; the total is the sum of the lines. */
export function priceUsage(totals: Partial<Record<string, number>>): { lines: PricedLine[]; totalCents: number } {
  const lines: PricedLine[] = [];
  for (const [resourceType, quantity] of Object.entries(totals)) {
    const rate = USAGE_RATE_CARD[resourceType as UsageResourceType];
    if (!rate || quantity === undefined || !Number.isFinite(quantity) || quantity <= 0) continue;
    const amountCents = Math.round(quantity * rate.cents);
    lines.push({
      resourceType,
      label: rate.label,
      quantity: Math.round(quantity * 1e6) / 1e6,
      unit: rate.unit,
      rateCents: rate.cents,
      amountCents,
    });
  }
  return { lines, totalCents: lines.reduce((s, l) => s + l.amountCents, 0) };
}

/**
 * Cost in cents of aggregated usage, computed exactly as an invoice would bill
 * it (per-line rounding), so spending caps and invoices never disagree.
 */
export function estimateCostCents(totals: Partial<Record<string, number>>): number {
  return priceUsage(totals).totalCents;
}

// ─── PRICING-PAGE CALCULATOR ─────────────────────────────────────────────────

/** Hours in the month the pricing-page estimate assumes (an always-on service). */
export const PRICING_HOURS_PER_MONTH = 730;

/** Resources the pricing-page calculator estimates (the metered rows of the rate card). */
export type CalculatorResourceType = "CPU_ACTIVE_SECONDS" | "MEMORY_GIB_HOURS" | "EGRESS_GB";

export interface MonthlyServiceEstimate {
  hoursPerMonth: number;
  cpuSeconds: number;
  memoryGibHours: number;
  egressGb: number;
  lineCents: Record<CalculatorResourceType, number>;
  totalCents: number;
}

const nonNegative = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * The pricing-page cost estimator as a pure function, so the page and
 * tests/verify-pricing-calculator.ts share one implementation. Quantities for one always-on
 * service over a PRICING_HOURS_PER_MONTH-hour month, priced by priceUsage (the invoice path):
 * per-line rounding, total = sum of lines. No rates live here — only USAGE_RATE_CARD.
 */
export function estimateMonthlyServiceCost(input: {
  vcpu: number;
  memoryGib: number;
  egressGb: number;
}): MonthlyServiceEstimate {
  const cpuSeconds = nonNegative(input.vcpu) * PRICING_HOURS_PER_MONTH * 3600;
  const memoryGibHours = nonNegative(input.memoryGib) * PRICING_HOURS_PER_MONTH;
  const egressGb = nonNegative(input.egressGb);
  const { lines, totalCents } = priceUsage({
    CPU_ACTIVE_SECONDS: cpuSeconds,
    MEMORY_GIB_HOURS: memoryGibHours,
    EGRESS_GB: egressGb,
  });
  const lineCents: Record<CalculatorResourceType, number> = {
    CPU_ACTIVE_SECONDS: 0,
    MEMORY_GIB_HOURS: 0,
    EGRESS_GB: 0,
  };
  for (const line of lines) lineCents[line.resourceType as CalculatorResourceType] = line.amountCents;
  return { hoursPerMonth: PRICING_HOURS_PER_MONTH, cpuSeconds, memoryGibHours, egressGb, lineCents, totalCents };
}

// ─── SUBSCRIPTION PLANS ──────────────────────────────────────────────────────

export interface SubscriptionPlan {
  key: string;
  name: string;
  monthlyPriceCents: number;
  includedCreditsCents: number;
  maxServices: number;
  maxMembers: number;
  customDomains: boolean;
  supportLevel: string;
  badge?: string;
}

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    key: "free",
    name: "Free",
    monthlyPriceCents: 0,
    includedCreditsCents: 0,
    maxServices: 1,
    maxMembers: 1,
    customDomains: false,
    supportLevel: "Community",
  },
  {
    key: "hobby",
    name: "Hobby",
    monthlyPriceCents: 500,       // $5/mo
    includedCreditsCents: 500,
    maxServices: 5,
    maxMembers: 1,
    customDomains: false,
    supportLevel: "Community",
  },
  {
    key: "pro",
    name: "Pro",
    monthlyPriceCents: 1500,      // $15/mo
    includedCreditsCents: 1500,
    maxServices: 20,
    maxMembers: 5,
    customDomains: true,
    supportLevel: "Email (48h)",
  },
  {
    key: "max",
    name: "Max",
    monthlyPriceCents: 5000,      // $50/mo
    includedCreditsCents: 5000,
    maxServices: 50,
    maxMembers: 15,
    customDomains: true,
    supportLevel: "Priority (24h)",
    badge: "Most Popular",
  },
  {
    key: "team",
    name: "Team",
    monthlyPriceCents: 10000,     // $100/mo
    includedCreditsCents: 10000,
    maxServices: -1,              // unlimited
    maxMembers: -1,
    customDomains: true,
    supportLevel: "Priority (24h) + Slack",
    badge: "Best Value",
  },
  {
    key: "enterprise",
    name: "Enterprise",
    monthlyPriceCents: -1,
    includedCreditsCents: -1,
    maxServices: -1,
    maxMembers: -1,
    customDomains: true,
    supportLevel: "Dedicated SLA",
  },
];

export const FREE_PLAN = SUBSCRIPTION_PLANS[0];

/** Unknown/null plan keys are Free — never silently Hobby. */
export function getSubscriptionPlan(planKey?: string | null): SubscriptionPlan {
  return SUBSCRIPTION_PLANS.find((plan) => plan.key === planKey) ?? FREE_PLAN;
}

/** Paid limits apply only while Polar reports the subscription usable. */
export function effectivePlan(planKey?: string | null, status?: string | null): SubscriptionPlan {
  const plan = getSubscriptionPlan(planKey);
  if (plan.key === "free" || plan.key === "enterprise") return plan;
  return status === "active" || status === "trialing" || status === "past_due" ? plan : FREE_PLAN;
}

export function limitReached(limit: number, current: number): boolean {
  return limit !== -1 && current >= limit;
}
