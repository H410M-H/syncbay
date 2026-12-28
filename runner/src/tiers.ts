/**
 * Instance tiers — runner copy of the control-plane table.
 *
 * PLACEHOLDER SPECS: structured around the current 1 GiB runner; final
 * specs are Hassan's decision, required before TIER_ENFORCEMENT=enforce.
 * The table lives in tiers.json, byte-identical to src/lib/tiers.json in
 * the control plane (a test asserts equality). Edit both, or neither.
 * Logic mirrors src/lib/tiers.ts; keep the two in step.
 */

export interface InstanceTier {
  id: InstanceType;
  label: string;
  vcpu: number;
  memoryMb: number;
  sellable: boolean;
}

export const INSTANCE_TIER_IDS = ["lite", "standard-1", "standard-2", "standard-4"] as const;
export type InstanceType = (typeof INSTANCE_TIER_IDS)[number];

// Embedded copy of tiers.json (JSON module imports break the runner's
// NodeNext build); the container-hardening test asserts this table and
// both tiers.json files stay identical.
export const INSTANCE_TIERS: Record<InstanceType, InstanceTier> = {
  lite: { id: "lite", label: "Lite", vcpu: 0.25, memoryMb: 512, sellable: true },
  "standard-1": { id: "standard-1", label: "Standard-1", vcpu: 1, memoryMb: 1024, sellable: true },
  "standard-2": { id: "standard-2", label: "Standard-2", vcpu: 2, memoryMb: 2048, sellable: false },
  "standard-4": { id: "standard-4", label: "Standard-4", vcpu: 4, memoryMb: 4096, sellable: false },
};

export type TierEnforcementMode = "off" | "log" | "enforce";

export function coerceInstanceType(value: unknown): InstanceType {
  if (typeof value === "string" && (INSTANCE_TIER_IDS as readonly string[]).includes(value)) {
    return value as InstanceType;
  }
  if (value !== undefined && value !== null && value !== "") {
    console.warn(`[tiers] unknown instanceType ${JSON.stringify(value)} coerced to "lite"`);
  }
  return "lite";
}

export interface TierCaps {
  memoryMb: number;
  cpus: number;
  applied: boolean;
  clamped: boolean;
}

export const GRANDFATHERED_CAPS = { memoryMb: 1024, cpus: 1 } as const;

export function resolveTierCaps(input: {
  instanceType?: string | null;
  mode: TierEnforcementMode;
  grandfathered: boolean;
  envMemoryCeilingMb?: number;
  envCpuCeiling?: number;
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
