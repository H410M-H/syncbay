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

/**
 * Plan catalogue. Prices are USD cents; included credits equal the price paid
 * (1 credit = 1 cent), granted once per paid period: monthly plans grant
 * `monthlyPriceCents` credits each month, annual plans grant the full
 * `annualPriceCents` once per annual order. Annual = 10x monthly (two months
 * free). `null` price/credits = custom (Enterprise, sold manually, never via
 * Polar checkout); `null` limits = unlimited. No -1 sentinels.
 */
export type PlanKey = "free" | "hobby" | "pro" | "max" | "team" | "enterprise";
export type PaidPlanKey = "hobby" | "pro" | "max" | "team";
export type BillingInterval = "monthly" | "annual";

export interface SubscriptionPlan {
  key: PlanKey;
  name: string;
  monthlyPriceCents: number | null;
  annualPriceCents: number | null;
  /** Credits granted per monthly period (= monthly price; null = custom). */
  includedCreditsCents: number | null;
  /** Credits granted once per annual order (= annual price; null = custom). */
  annualIncludedCreditsCents: number | null;
  maxServices: number | null;
  maxMembers: number | null;
  customDomains: boolean;
  supportLevel: string;
  badge?: string;
}

function pricedPlan(
  plan: Omit<SubscriptionPlan, "annualPriceCents" | "includedCreditsCents" | "annualIncludedCreditsCents"> & {
    monthlyPriceCents: number;
  }
): SubscriptionPlan {
  const annualPriceCents = plan.monthlyPriceCents * 10;
  return {
    ...plan,
    annualPriceCents,
    includedCreditsCents: plan.monthlyPriceCents,
    annualIncludedCreditsCents: annualPriceCents,
  };
}

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  pricedPlan({
    key: "free", name: "Free", monthlyPriceCents: 0,
    maxServices: 1, maxMembers: 1, customDomains: false, supportLevel: "Community",
  }),
  pricedPlan({
    key: "hobby", name: "Hobby", monthlyPriceCents: 500,
    maxServices: 5, maxMembers: 1, customDomains: false, supportLevel: "Community",
  }),
  pricedPlan({
    key: "pro", name: "Pro", monthlyPriceCents: 1500,
    maxServices: 20, maxMembers: 5, customDomains: true, supportLevel: "Email (48h)",
  }),
  pricedPlan({
    key: "max", name: "Max", monthlyPriceCents: 5000,
    maxServices: 50, maxMembers: 15, customDomains: true,
    supportLevel: "Priority (24h)", badge: "Most Popular",
  }),
  pricedPlan({
    key: "team", name: "Team", monthlyPriceCents: 10000,
    maxServices: null, maxMembers: null, customDomains: true,
    supportLevel: "Priority (24h) + Slack", badge: "Best Value",
  }),
  {
    key: "enterprise", name: "Enterprise",
    monthlyPriceCents: null, annualPriceCents: null,
    includedCreditsCents: null, annualIncludedCreditsCents: null,
    maxServices: null, maxMembers: null, customDomains: true,
    supportLevel: "Custom support terms",
  },
];

export const FREE_PLAN = SUBSCRIPTION_PLANS[0];
export const PAID_PLAN_KEYS: PaidPlanKey[] = ["hobby", "pro", "max", "team"];

export function isPaidPlanKey(value: unknown): value is PaidPlanKey {
  return typeof value === "string" && (PAID_PLAN_KEYS as string[]).includes(value);
}

export function isBillingInterval(value: unknown): value is BillingInterval {
  return value === "monthly" || value === "annual";
}

/** Unknown/null plan keys are Free — never silently Hobby. */
export function getSubscriptionPlan(planKey?: string | null): SubscriptionPlan {
  return SUBSCRIPTION_PLANS.find((plan) => plan.key === planKey) ?? FREE_PLAN;
}

export function planPriceCents(plan: SubscriptionPlan, interval: BillingInterval): number | null {
  return interval === "annual" ? plan.annualPriceCents : plan.monthlyPriceCents;
}

/** Included credits for one paid period; equals the price for priced plans. */
export function planIncludedCreditsCents(
  plan: SubscriptionPlan,
  interval: BillingInterval
): number | null {
  return interval === "annual" ? plan.annualIncludedCreditsCents : plan.includedCreditsCents;
}

/** Days a failed-payment subscription is retained for recovery. */
export const PAST_DUE_GRACE_DAYS = 10;

export interface WorkspacePlanState {
  subscriptionPlanKey?: string | null;
  subscriptionStatus?: string | null;
  /** Staff-granted plan override (later staff PR writes these fields). */
  manualPlanKey?: string | null;
  manualPlanExpiresAt?: Date | string | null;
  pastDueSince?: Date | string | null;
  graceEndsAt?: Date | string | null;
}

export interface SubscriptionAccess {
  /** Plan whose limits apply right now. */
  effectivePlan: SubscriptionPlan;
  /** Paid plan retained on the workspace (for recovery/display), if any. */
  retainedPlanKey: PlanKey | null;
  /**
   * True when services must be stopped: payment failed (past_due). Services
   * stop immediately on past_due — the 10-day grace only retains the plan so
   * paying within it restores the same plan; it does not keep services or
   * paid limits running.
   */
  servicesStopped: boolean;
  /** Grace deadline while past_due; after it the workspace downgrades to Free. */
  graceEndsAt: Date | null;
  /** Past grace with a retained paid plan: downgrade to Free is due. */
  downgradeDue: boolean;
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Single source of truth for plan access:
 * - an unexpired manual (staff-granted) plan wins;
 * - Enterprise (manual/custom) applies as recorded;
 * - a paid Polar/Stripe plan applies only while active/trialing;
 * - past_due: services stopped immediately, effective limits are Free, the
 *   paid plan is retained until graceEndsAt (pastDueSince + 10 days) so a
 *   recovered payment restores it; after grace, downgrade to Free is due.
 */
export function subscriptionAccess(state: WorkspacePlanState, now = new Date()): SubscriptionAccess {
  const manualExpiry = toDate(state.manualPlanExpiresAt);
  if (state.manualPlanKey && (!manualExpiry || manualExpiry > now)) {
    const manual = getSubscriptionPlan(state.manualPlanKey);
    if (manual.key !== "free") {
      return { effectivePlan: manual, retainedPlanKey: manual.key, servicesStopped: false, graceEndsAt: null, downgradeDue: false };
    }
  }
  const plan = getSubscriptionPlan(state.subscriptionPlanKey);
  if (plan.key === "free") {
    return { effectivePlan: FREE_PLAN, retainedPlanKey: null, servicesStopped: false, graceEndsAt: null, downgradeDue: false };
  }
  if (plan.key === "enterprise") {
    return { effectivePlan: plan, retainedPlanKey: plan.key, servicesStopped: false, graceEndsAt: null, downgradeDue: false };
  }
  if (state.subscriptionStatus === "active" || state.subscriptionStatus === "trialing") {
    return { effectivePlan: plan, retainedPlanKey: plan.key, servicesStopped: false, graceEndsAt: null, downgradeDue: false };
  }
  if (state.subscriptionStatus === "past_due") {
    const since = toDate(state.pastDueSince);
    const graceEndsAt =
      toDate(state.graceEndsAt) ??
      (since ? new Date(since.getTime() + PAST_DUE_GRACE_DAYS * 24 * 60 * 60 * 1000) : null);
    return {
      effectivePlan: FREE_PLAN,
      retainedPlanKey: plan.key,
      servicesStopped: true,
      graceEndsAt,
      downgradeDue: graceEndsAt !== null && graceEndsAt <= now,
    };
  }
  return { effectivePlan: FREE_PLAN, retainedPlanKey: null, servicesStopped: false, graceEndsAt: null, downgradeDue: false };
}

/** Paid limits apply only while the subscription is usable (see subscriptionAccess). */
export function effectivePlan(planKey?: string | null, status?: string | null): SubscriptionPlan {
  return subscriptionAccess({ subscriptionPlanKey: planKey, subscriptionStatus: status }).effectivePlan;
}

export function limitReached(limit: number | null, current: number): boolean {
  return limit !== null && current >= limit;
}
