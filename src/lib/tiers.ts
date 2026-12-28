/**
 * Instance tiers — single source of truth.
 *
 * PLACEHOLDER SPECS: the vCPU/memory numbers below are structured around
 * what the current 1 GiB runner can honestly deliver and are NOT final.
 * Final specs and the sellable set are Hassan's decision, required before
 * TIER_ENFORCEMENT is flipped to "enforce". Billing is usage-metered;
 * a tier sets resource caps, it is not a fixed-price plan.
 *
 * The table itself lives in tiers.json so the runner package can carry an
 * identical copy (runner/src/tiers.json); a runner test asserts the two
 * files stay byte-identical. Edit both, or neither.
 */
import { z } from "zod";
import tiersJson from "./tiers.json";

export interface InstanceTier {
  id: InstanceType;
  label: string;
  vcpu: number;
  memoryMb: number;
  /** False = defined but not offered until a runner host can honour it. */
  sellable: boolean;
}

export const INSTANCE_TIER_IDS = ["lite", "standard-1", "standard-2", "standard-4"] as const;
export type InstanceType = (typeof INSTANCE_TIER_IDS)[number];

export const INSTANCE_TIERS = tiersJson as Record<InstanceType, InstanceTier>;

export const instanceTypeSchema = z.enum(INSTANCE_TIER_IDS);

export function isInstanceType(value: unknown): value is InstanceType {
  return typeof value === "string" && (INSTANCE_TIER_IDS as readonly string[]).includes(value);
}

/** Coerce an unknown stored/manifest value to a tier, warning on drift. */
export function coerceInstanceType(value: unknown): InstanceType {
  if (isInstanceType(value)) return value;
  if (value !== undefined && value !== null && value !== "") {
    console.warn(`[tiers] unknown instanceType ${JSON.stringify(value)} coerced to "lite"`);
  }
  return "lite";
}

/** Human label rendered everywhere a tier is offered, e.g. "Lite — 0.25 vCPU, 512 MB RAM". */
export function tierOptionLabel(tier: InstanceTier): string {
  const mem = tier.memoryMb >= 1024 ? `${tier.memoryMb / 1024} GB RAM` : `${tier.memoryMb} MB RAM`;
  const suffix = tier.sellable ? "" : " (coming with larger runners)";
  return `${tier.label} — ${tier.vcpu} vCPU, ${mem}${suffix}`;
}

export type TierEnforcementMode = "off" | "log" | "enforce";

/**
 * Rollout flag. Default "off": tier selection changes labels only, exactly
 * as before this module existed. "log" computes and logs would-be caps.
 * "enforce" applies caps to non-grandfathered services — flipping to
 * enforce requires Hassan's final specs and Sarah's approval.
 */
export function tierEnforcementMode(env: Record<string, string | undefined> = process.env): TierEnforcementMode {
  const value = (env.TIER_ENFORCEMENT || "off").toLowerCase();
  return value === "log" || value === "enforce" ? value : "off";
}

/**
 * Grandfathering: services created before TIER_ENFORCEMENT_CUTOFF (ISO
 * date) keep today's effective caps (1g / 1 CPU) so no existing service —
 * emochipk included — is shrunk by enforcement. With no cutoff set, every
 * service is grandfathered (the safe default until enforce is approved).
 */
export function isTierGrandfathered(
  serviceCreatedAt: Date | string | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const cutoff = env.TIER_ENFORCEMENT_CUTOFF?.trim();
  if (!cutoff) return true;
  const cutoffMs = Date.parse(cutoff);
  if (!Number.isFinite(cutoffMs)) return true;
  const createdMs = serviceCreatedAt ? Date.parse(String(serviceCreatedAt)) : NaN;
  if (!Number.isFinite(createdMs)) return true;
  return createdMs < cutoffMs;
}

export interface TierCaps {
  memoryMb: number;
  cpus: number;
  /** True when tier caps (not the uniform defaults) should be applied. */
  applied: boolean;
  /** True when a ceiling (operator env or host RAM) reduced the tier caps. */
  clamped: boolean;
}

/** Today's uniform container caps, kept for grandfathered/off services. */
export const GRANDFATHERED_CAPS = { memoryMb: 1024, cpus: 1 } as const;

/**
 * Resolve the container caps for a service. Pure; shared logic with the
 * runner copy in runner/src/tiers.ts (keep the two in step).
 */
export function resolveTierCaps(input: {
  instanceType?: string | null;
  mode: TierEnforcementMode;
  grandfathered: boolean;
  /** Operator ceiling from RUNNER_CONTAINER_MEMORY, in MB, if set. */
  envMemoryCeilingMb?: number;
  /** Operator ceiling from RUNNER_CONTAINER_CPUS, if set. */
  envCpuCeiling?: number;
  /** Host RAM in MB; tier memory is clamped to host minus a reserve. */
  hostMemoryMb?: number;
}): TierCaps {
  const tier = INSTANCE_TIERS[coerceInstanceType(input.instanceType)];
  let memoryMb = tier.memoryMb;
  let cpus = tier.vcpu;
  let clamped = false;
  if (input.envMemoryCeilingMb && memoryMb > input.envMemoryCeilingMb) {
    memoryMb = input.envMemoryCeilingMb;
    clamped = true;
  }
  if (input.envCpuCeiling && cpus > input.envCpuCeiling) {
    cpus = input.envCpuCeiling;
    clamped = true;
  }
  if (input.hostMemoryMb) {
    const hostCap = Math.max(128, input.hostMemoryMb - 256);
    if (memoryMb > hostCap) {
      memoryMb = hostCap;
      clamped = true;
    }
  }
  if (input.mode !== "enforce" || input.grandfathered) {
    return { memoryMb: GRANDFATHERED_CAPS.memoryMb, cpus: GRANDFATHERED_CAPS.cpus, applied: false, clamped };
  }
  return { memoryMb, cpus, applied: true, clamped };
}
