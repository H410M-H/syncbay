/**
 * A9 Phase 1 volume usage: measure + surface + creation guardrails only.
 * No pause/block enforcement and no billing from these measurements.
 * Caps are host-safe guardrails (single runner disk shared with images/DBs),
 * not plan pricing: 20 GB per volume / 50 GB allocated per workspace for
 * non-staff; staff workspaces keep a higher per-volume ceiling and no
 * aggregate cap, consistent with staff-unlimited. Plan caps are Hassan's
 * later decision. Flag rollback: VOLUME_USAGE_PHASE1=off disables guardrails
 * and usage persistence.
 */
export const VOLUME_MAX_GB = 20;
export const VOLUME_STAFF_MAX_GB = 100;
export const VOLUME_WORKSPACE_MAX_GB = 50;
export const HOST_DISK_CRITICAL_FREE_BYTES = 2 * 1024 ** 3;
export const HOST_DISK_CRITICAL_FREE_RATIO = 0.05;

export function volumeUsagePhase1Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !["off", "false", "0", "no"].includes((env.VOLUME_USAGE_PHASE1 || "").trim().toLowerCase());
}

export type VolumeEnforcementState = "UNKNOWN" | "OK" | "WARN" | "OVER";

export function volumeState(usedBytes: number | null | undefined, sizeGb: number): VolumeEnforcementState {
  if (usedBytes === null || usedBytes === undefined || !Number.isFinite(usedBytes)) return "UNKNOWN";
  const cap = sizeGb * 1024 ** 3;
  if (usedBytes >= cap) return "OVER";
  if (usedBytes >= cap * 0.8) return "WARN";
  return "OK";
}

/** Returns an error message when creation should be refused, else null. */
export function volumeCreationRefusal(input: {
  sizeGb: number;
  workspaceAllocatedGb: number;
  staffOwned: boolean;
  hostFreeBytes?: number | null;
  hostTotalBytes?: number | null;
}): string | null {
  const perVolumeCap = input.staffOwned ? VOLUME_STAFF_MAX_GB : VOLUME_MAX_GB;
  if (input.sizeGb > perVolumeCap) {
    return `Volume size ${input.sizeGb} GB exceeds the ${perVolumeCap} GB per-volume guardrail.`;
  }
  if (!input.staffOwned && input.workspaceAllocatedGb + input.sizeGb > VOLUME_WORKSPACE_MAX_GB) {
    return `Workspace volume allocation would exceed the ${VOLUME_WORKSPACE_MAX_GB} GB guardrail (currently ${input.workspaceAllocatedGb} GB allocated).`;
  }
  if (hostDiskCritical(input.hostFreeBytes, input.hostTotalBytes)) {
    return "Runner host disk is critically low; new volume creation is paused to protect existing services.";
  }
  return null;
}

export function hostDiskCritical(freeBytes?: number | null, totalBytes?: number | null): boolean {
  if (freeBytes === null || freeBytes === undefined || !Number.isFinite(freeBytes)) return false;
  if (freeBytes < HOST_DISK_CRITICAL_FREE_BYTES) return true;
  return Boolean(totalBytes && totalBytes > 0 && freeBytes / totalBytes < HOST_DISK_CRITICAL_FREE_RATIO);
}
