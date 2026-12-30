/** Mirror of src/lib/replicas.ts (runner is a separate package). */
export const MAX_REPLICAS = 5;

export function clampReplicas(requested: unknown, prebuilt: boolean): number {
  const n = Math.floor(Number(requested));
  if (!Number.isFinite(n) || n < 1 || !prebuilt) return 1;
  return Math.min(n, MAX_REPLICAS);
}

/** Container name for replica index (0 = primary, keeps the legacy name). */
export function replicaContainerName(primaryName: string, index: number): string {
  return index <= 0 ? primaryName : `${primaryName}-r${index + 1}`;
}
