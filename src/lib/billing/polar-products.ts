import { isPolarEnvironmentConfigured } from "./polar-env";

export type CreditPackKey = "starter_10" | "builder_25" | "scale_100";

export interface CreditPackConfig {
  key: CreditPackKey;
  name: string;
  description: string;
  priceCents: number;
  baseCredits: number;
  bonusCredits: number;
  bonusPercent: number;
  totalCredits: number;
  envVar:
    | "POLAR_PRODUCT_ID_CREDITS_10"
    | "POLAR_PRODUCT_ID_CREDITS_25"
    | "POLAR_PRODUCT_ID_CREDITS_100";
  visibility: "private";
  highlighted?: boolean;
}

export const CREDIT_PACKS: Record<CreditPackKey, CreditPackConfig> = {
  starter_10: {
    key: "starter_10",
    name: "Starter Compute Pack",
    description:
      "Add 1,000 prepaid compute credits ($10.00) to your Syncbay workspace for container deployments, build minutes, and edge bandwidth.",
    priceCents: 1000,
    baseCredits: 1000,
    bonusCredits: 0,
    bonusPercent: 0,
    totalCredits: 1000,
    envVar: "POLAR_PRODUCT_ID_CREDITS_10",
    visibility: "private",
  },
  builder_25: {
    key: "builder_25",
    name: "Builder Compute Pack",
    description:
      "Add 2,750 prepaid compute credits (includes 10% bonus credits) for production workloads, PR preview environments, and dedicated runner builds.",
    priceCents: 2500,
    baseCredits: 2500,
    bonusCredits: 250,
    bonusPercent: 10,
    totalCredits: 2750,
    envVar: "POLAR_PRODUCT_ID_CREDITS_25",
    visibility: "private",
    highlighted: true,
  },
  scale_100: {
    key: "scale_100",
    name: "Scale Compute Pack",
    description:
      "Add 12,000 prepaid compute credits (includes 20% bonus credits) for high-concurrency container fleets, priority runner queues, and sustained edge traffic.",
    priceCents: 10000,
    baseCredits: 10000,
    bonusCredits: 2000,
    bonusPercent: 20,
    totalCredits: 12000,
    envVar: "POLAR_PRODUCT_ID_CREDITS_100",
    visibility: "private",
  },
};

export const CREDIT_PACK_LIST: CreditPackConfig[] = [
  CREDIT_PACKS.starter_10,
  CREDIT_PACKS.builder_25,
  CREDIT_PACKS.scale_100,
];

export function isCreditPackKey(value: unknown): value is CreditPackKey {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(CREDIT_PACKS, value)
  );
}

/** Checkout must not accept payment before paid-order webhooks can be verified. */
function isPackAvailable(pack: CreditPackConfig): boolean {
  return Boolean(
    isPolarEnvironmentConfigured() &&
    process.env.POLAR_ACCESS_TOKEN?.trim() &&
    process.env.POLAR_WEBHOOK_SECRET?.trim() &&
    process.env[pack.envVar]?.trim()
  );
}

export function getPolarProductIdForPack(packKey: CreditPackKey): string {
  const pack = CREDIT_PACKS[packKey];
  if (!isPackAvailable(pack)) {
    throw new Error(
      "This credit pack is temporarily unavailable. Please contact support."
    );
  }
  return process.env[pack.envVar]!.trim();
}

/**
 * Resolves a credit pack strictly from server-side config.
 * Never trusts raw credit amounts from webhook metadata.
 */
export function resolveCreditPack(params: {
  packKey?: unknown;
  productId?: string | null;
}): CreditPackConfig | null {
  if (isCreditPackKey(params.packKey)) {
    const pack = CREDIT_PACKS[params.packKey];
    const configuredId = process.env[pack.envVar]?.trim();
    if (params.productId && configuredId && configuredId !== params.productId) {
      return null;
    }
    return pack;
  }

  if (params.productId) {
    for (const pack of CREDIT_PACK_LIST) {
      if (process.env[pack.envVar]?.trim() === params.productId) {
        return pack;
      }
    }
  }

  return null;
}

export function getPublicCreditPacks() {
  return CREDIT_PACK_LIST.map((pack) => ({
    key: pack.key,
    name: pack.name,
    description: pack.description,
    priceCents: pack.priceCents,
    baseCredits: pack.baseCredits,
    bonusCredits: pack.bonusCredits,
    bonusPercent: pack.bonusPercent,
    totalCredits: pack.totalCredits,
    highlighted: Boolean(pack.highlighted),
    available: isPackAvailable(pack),
  }));
}
