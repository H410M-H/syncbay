/**
 * Runner pool monitoring summary for the admin overview: per-node health,
 * load score, circuit-breaker state and dispatch-queue pressure in one
 * honest snapshot (measured values only; absent health stays absent).
 */
import { breakerOpen, dispatchQueue, type QueueSnapshot, type RunnerNodeHealth } from "./runner-pool";

export interface RunnerMonitoring {
  nodes: Array<{
    id: string;
    online: boolean;
    eligible: boolean;
    score: number | null;
    reason?: string;
    version?: string;
    activeJobs?: number;
    ramFreeMb?: number;
    ramTotalMb?: number;
    load1?: number;
    breakerOpen: boolean;
  }>;
  online: number;
  eligible: number;
  queue: QueueSnapshot;
}

export function summarizeRunnerMonitoring(
  ranked: RunnerNodeHealth[],
  queue: QueueSnapshot = dispatchQueue.snapshot(),
  isBreakerOpen: (nodeId: string) => boolean = breakerOpen
): RunnerMonitoring {
  const nodes = ranked.map((r) => ({
    id: r.node.id,
    online: Boolean(r.health.online),
    eligible: r.eligible,
    score: Number.isFinite(r.score) ? Math.round(r.score * 10) / 10 : null,
    reason: r.reason,
    version: r.health.version ?? undefined,
    activeJobs: r.health.activeJobs,
    ramFreeMb: r.health.resources?.ramFreeMb,
    ramTotalMb: r.health.resources?.ramTotalMb,
    load1: r.health.resources?.load1,
    breakerOpen: isBreakerOpen(r.node.id),
  }));
  return {
    nodes,
    online: nodes.filter((n) => n.online).length,
    eligible: nodes.filter((n) => n.eligible).length,
    queue,
  };
}
