/**
 * Polar subscription plan products: one private recurring product per paid
 * plan x interval (Hobby/Pro/Max/Team x monthly/annual = 8 products).
 * Product IDs live only in server env vars; public surfaces expose
 * availability, never IDs or env var names. Free has no Polar product and
 * Enterprise is custom/manual — neither is sold through Polar checkout.
 * Saved cards live only in the Polar customer portal; Syncbay never stores
 * card details for Polar subscriptions.
 */
import {
  getSubscriptionPlan,
  planIncludedCreditsCents,
  planPriceCents,
  PAID_PLAN_KEYS,
  type BillingInterval,
  type PaidPlanKey,
} from "./pricing";
import { isPolarEnvironmentConfigured } from "./polar-env";

export type PolarPlanProductEnvVar =
  | "POLAR_PRODUCT_ID_PLAN_HOBBY_MONTHLY"
  | "POLAR_PRODUCT_ID_PLAN_HOBBY_ANNUAL"
  | "POLAR_PRODUCT_ID_PLAN_PRO_MONTHLY"
  | "POLAR_PRODUCT_ID_PLAN_PRO_ANNUAL"
  | "POLAR_PRODUCT_ID_PLAN_MAX_MONTHLY"
  | "POLAR_PRODUCT_ID_PLAN_MAX_ANNUAL"
  | "POLAR_PRODUCT_ID_PLAN_TEAM_MONTHLY"
  | "POLAR_PRODUCT_ID_PLAN_TEAM_ANNUAL";

export interface PolarPlanProductConfig {
  planKey: PaidPlanKey;
  interval: BillingInterval;
  /** Polar recurring_interval value for this product. */
  recurringInterval: "month" | "year";
  name: string;
  description: string;
  priceCents: number;
  /** Credits granted once per paid period (= price; annual grants in full). */
  includedCreditsCents: number;
  envVar: PolarPlanProductEnvVar;
  visibility: "private";
}

export function polarPlanProductEnvVar(
  planKey: PaidPlanKey,
  interval: BillingInterval
): PolarPlanProductEnvVar {
  return `POLAR_PRODUCT_ID_PLAN_${planKey.toUpperCase()}_${interval.toUpperCase()}` as PolarPlanProductEnvVar;
}

function planProduct(planKey: PaidPlanKey, interval: BillingInterval): PolarPlanProductConfig {
  const plan = getSubscriptionPlan(planKey);
  const priceCents = planPriceCents(plan, interval);
  const includedCreditsCents = planIncludedCreditsCents(plan, interval);
  if (priceCents === null || includedCreditsCents === null) {
    throw new Error(`Plan ${planKey} is not a priced Polar plan.`);
  }
  const label = interval === "annual" ? "Annual" : "Monthly";
  return {
    planKey,
    interval,
    recurringInterval: interval === "annual" ? "year" : "month",
    name: `Syncbay ${plan.name} (${label})`,
    description:
      `Syncbay ${plan.name} plan, billed ${interval === "annual" ? "yearly" : "monthly"}. ` +
      `Includes ${includedCreditsCents.toLocaleString()} compute credits per ` +
      `${interval === "annual" ? "year, granted in full on payment" : "month"}.`,
    priceCents,
    includedCreditsCents,
    envVar: polarPlanProductEnvVar(planKey, interval),
    visibility: "private",
  };
}

export const POLAR_PLAN_PRODUCTS: PolarPlanProductConfig[] = PAID_PLAN_KEYS.flatMap(
  (planKey) => [planProduct(planKey, "monthly"), planProduct(planKey, "annual")]
);

export function getPolarPlanProductConfig(
  planKey: PaidPlanKey,
  interval: BillingInterval
): PolarPlanProductConfig {
  return POLAR_PLAN_PRODUCTS.find(
    (product) => product.planKey === planKey && product.interval === interval
  )!;
}

/**
 * Checkout/webhook preflight: never take subscription money unless the token,
 * webhook secret, exact POLAR_ENV and this product ID are all configured.
 */
export function isPolarPlanProductAvailable(config: PolarPlanProductConfig): boolean {
  return Boolean(
    isPolarEnvironmentConfigured() &&
      process.env.POLAR_ACCESS_TOKEN?.trim() &&
      process.env.POLAR_WEBHOOK_SECRET?.trim() &&
      process.env[config.envVar]?.trim()
  );
}

export function getPolarProductIdForPlan(planKey: PaidPlanKey, interval: BillingInterval): string {
  const config = getPolarPlanProductConfig(planKey, interval);
  if (!isPolarPlanProductAvailable(config)) {
    throw new Error("This plan is temporarily unavailable. Please contact support.");
  }
  return process.env[config.envVar]!.trim();
}

/**
 * Resolves a plan product by exact configured product ID only. Webhook
 * metadata is never trusted to name a plan. If the same ID is configured for
 * more than one plan/interval the config is ambiguous and resolves to null.
 */
export function resolvePolarPlanProduct(
  productId: string | null | undefined
): PolarPlanProductConfig | null {
  if (!productId) return null;
  const matches = POLAR_PLAN_PRODUCTS.filter(
    (config) => process.env[config.envVar]?.trim() === productId
  );
  return matches.length === 1 ? matches[0] : null;
}

/** Plan/interval pairs whose product ID is not configured (no IDs/env names). */
export function missingPolarPlanProducts(): { planKey: PaidPlanKey; interval: BillingInterval }[] {
  return POLAR_PLAN_PRODUCTS.filter((config) => !process.env[config.envVar]?.trim()).map(
    ({ planKey, interval }) => ({ planKey, interval })
  );
}

/** Public catalogue: prices and readiness only — never product IDs/env vars. */
export function getPublicPolarPlanProducts() {
  return POLAR_PLAN_PRODUCTS.map((config) => ({
    planKey: config.planKey,
    interval: config.interval,
    priceCents: config.priceCents,
    includedCreditsCents: config.includedCreditsCents,
    available: isPolarPlanProductAvailable(config),
  }));
}
