/**
 * Prebuilt replicas: one digest-pinned image / standalone tarball, N identical
 * containers on the hosting runner, edge-balanced across their host ports.
 * Replicas are prebuilt-only: a source build would rebuild per replica and
 * replicas could diverge; prebuilt artifacts are byte-identical by digest /
 * checksum, so every replica serves exactly the same code.
 */
export const MAX_REPLICAS = 8;
export const PREBUILT_SOURCE_TYPES = ["prebuilt-image", "prebuilt-tarball"] as const;

export function isPrebuiltSource(sourceType: string | null | undefined): boolean {
  return (PREBUILT_SOURCE_TYPES as readonly string[]).includes(sourceType ?? "");
}

/** Clamp a requested replica count; >1 only for prebuilt sources. Pure. */
export function clampReplicas(requested: unknown, sourceType: string | null | undefined): number {
  const n = Math.floor(Number(requested));
  if (!Number.isFinite(n) || n < 1) return 1;
  if (!isPrebuiltSource(sourceType)) return 1;
  return Math.min(n, MAX_REPLICAS);
}

export interface ReplicaUpstream {
  runnerId?: string;
  runnerUrl?: string;
  targetPort: number;
  upstreamUrl: string;
  weight: number;
  healthy: boolean;
}

/** Edge upstreams for a deployment's replica host ports (primary first). Pure. */
export function replicaUpstreams(
  ports: Array<number | null | undefined>,
  affinity: { runnerId?: string; runnerUrl?: string } = {}
): ReplicaUpstream[] {
  const seen = new Set<number>();
  const out: ReplicaUpstream[] = [];
  for (const p of ports) {
    const port = Math.floor(Number(p));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || seen.has(port)) continue;
    seen.add(port);
    out.push({
      runnerId: affinity.runnerId,
      runnerUrl: affinity.runnerUrl,
      targetPort: port,
      upstreamUrl: `http://127.0.0.1:${port}`,
      weight: 1,
      healthy: true,
    });
  }
  return out;
}

/** Parse replica ports reported by a runner (array, JSON, or comma list). Pure. */
export function parseReplicaPorts(raw: unknown): number[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      list = Array.isArray(parsed) ? parsed : raw.split(",");
    } catch {
      list = raw.split(",");
    }
  }
  return replicaUpstreams(list as number[]).map((u) => u.targetPort);
}
