/**
 * Multi-runner registry, health scoring and least-load scheduling.
 *
 * Configuration (no new host is provisioned by this code):
 *   RUNNER_URL=https://runner.syncbay.app                 (legacy single runner, id "runner-1")
 *   RUNNER_URLS=eu-1@https://runner-eu.example,us-1@https://runner-us.example
 * Entries may omit the `id@` prefix; ids then default to runner-1, runner-2, …
 * RUNNER_URLS takes precedence and may repeat the legacy URL.
 *
 * Scheduling is least-loaded among healthy, non-outdated runners whose
 * circuit breaker is closed (or half-open). Score blends CPU load per core,
 * RAM pressure, swap pressure, active/waiting build jobs and probe latency,
 * so a 1 GiB host at load 9 / 39 MiB free loses to any idle peer and is
 * skipped entirely once its breaker opens after repeated failures.
 */

import type { RunnerHealth } from "./runner-config";

export interface RunnerNodeConfig {
  id: string;
  url: string;
  /** Relative capacity weight (>0); bigger hosts absorb proportionally more. */
  weight: number;
}

export interface RunnerNodeHealth {
  node: RunnerNodeConfig;
  health: RunnerHealth;
  /** Lower is less loaded. Infinity when ineligible. */
  score: number;
  eligible: boolean;
  reason?: string;
}

function normalizeRunnerUrl(raw: string): string | null {
  const value = raw.trim().replace(/\/+$/, "");
  if (!value) return null;
  const withScheme = /^https?:\/\//i.test(value)
    ? value
    : /^(localhost|127\.|0\.0\.0\.0)/.test(value)
      ? `http://${value}`
      : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.username = "";
    url.password = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** Parses RUNNER_URLS / RUNNER_URL from an env-like record. Pure. */
export function parseRunnerPool(env: Record<string, string | undefined> = process.env): RunnerNodeConfig[] {
  const raw = (env.RUNNER_URLS || "").trim();
  const entries = raw ? raw.split(/[,\n]/).map((s) => s.trim()).filter(Boolean) : env.RUNNER_URL ? [env.RUNNER_URL] : [];
  const weights = (env.RUNNER_POOL_WEIGHTS || "").split(",").map((s) => Number(s.trim()));
  const seen = new Set<string>();
  const nodes: RunnerNodeConfig[] = [];
  entries.forEach((entry, index) => {
    // Optional `id@url` or `id=url`; a bare URL contains "://" so only split
    // on the first @/= when what precedes it looks like an id.
    let id = "";
    let urlPart = entry;
    const match = entry.match(/^([A-Za-z0-9_.-]{1,64})@(.+)$/);
    if (match) {
      id = match[1];
      urlPart = match[2];
    }
    const url = normalizeRunnerUrl(urlPart);
    if (!url || seen.has(url)) return;
    seen.add(url);
    const weight = weights[index];
    nodes.push({
      id: id || `runner-${nodes.length + 1}`,
      url,
      weight: Number.isFinite(weight) && weight > 0 ? Math.min(weight, 100) : 1,
    });
  });
  // De-duplicate ids deterministically.
  const ids = new Set<string>();
  for (const node of nodes) {
    let id = node.id;
    let n = 2;
    while (ids.has(id)) id = `${node.id}-${n++}`;
    node.id = id;
    ids.add(id);
  }
  return nodes;
}

const clamp01 = (n: number) => Math.min(1.5, Math.max(0, n));

/**
 * Load score for one runner health snapshot. Lower wins.
 * Ineligible: offline, outdated, or RAM critically low (<64 MiB free on a
 * host that reports resources) — dispatching there caused OOM outages.
 */
export function scoreRunnerHealth(health: RunnerHealth, weight = 1): { score: number; eligible: boolean; reason?: string } {
  if (!health.online) return { score: Infinity, eligible: false, reason: health.error || "offline" };
  if (health.outdated) return { score: Infinity, eligible: false, reason: `outdated runner ${health.version ?? "unknown"}` };
  const r = health.resources;
  if (r && r.ramTotalMb > 0 && r.ramFreeMb < 64) {
    return { score: Infinity, eligible: false, reason: `critically low memory (${r.ramFreeMb} MiB free)` };
  }
  const cpu = r && r.cpus > 0 ? clamp01(r.load1 / r.cpus) : 0.25;
  const ram = r && r.ramTotalMb > 0 ? clamp01(r.ramUsedMb / r.ramTotalMb) : 0.25;
  const swap = r && r.swapTotalMb ? clamp01((r.swapUsedMb ?? 0) / r.swapTotalMb) : 0;
  const active = health.activeJobs ?? r?.concurrency.active ?? 0;
  const waiting = r?.concurrency.waiting ?? 0;
  const latency = Math.min(1, (health.latencyMs ?? 100) / 2000);
  const score = (cpu * 40 + ram * 30 + swap * 10 + active * 15 + waiting * 25 + latency * 5) / Math.max(weight, 0.01);
  return { score, eligible: true };
}

/** Least-loaded eligible node; deterministic tie-break by id. Pure. */
export function selectLeastLoaded(candidates: RunnerNodeHealth[]): RunnerNodeHealth | null {
  const eligible = candidates.filter((c) => c.eligible && Number.isFinite(c.score));
  eligible.sort((a, b) => a.score - b.score || a.node.id.localeCompare(b.node.id));
  return eligible[0] ?? null;
}

/** Ordered failover list: eligible by score, then ineligible as last resort. */
export function rankRunners(candidates: RunnerNodeHealth[]): RunnerNodeHealth[] {
  return [...candidates].sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return a.score - b.score || a.node.id.localeCompare(b.node.id);
  });
}

// ─── Circuit breaker (per process) ──────────────────────────────────────────

interface BreakerState {
  failures: number;
  openedUntil: number;
}

const breakers = new Map<string, BreakerState>();
const BREAKER_FAILURE_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 30_000;

export function breakerOpen(nodeId: string, now = Date.now()): boolean {
  const state = breakers.get(nodeId);
  return Boolean(state && state.openedUntil > now);
}

export function recordRunnerSuccess(nodeId: string): void {
  breakers.delete(nodeId);
}

export function recordRunnerFailure(nodeId: string, now = Date.now()): boolean {
  const state = breakers.get(nodeId) ?? { failures: 0, openedUntil: 0 };
  state.failures += 1;
  if (state.failures >= BREAKER_FAILURE_THRESHOLD) state.openedUntil = now + BREAKER_COOLDOWN_MS;
  breakers.set(nodeId, state);
  return state.openedUntil > now;
}

export function resetRunnerBreakers(): void {
  breakers.clear();
}

// ─── Bounded dispatch queue ─────────────────────────────────────────────────
// When every runner is saturated/offline, dispatches wait in a bounded FIFO
// instead of stampeding a dying host or failing instantly. Bounded so a
// long outage surfaces as an error, not unbounded memory / silent hangs.

export interface QueueSnapshot {
  active: number;
  waiting: number;
  maxConcurrent: number;
  maxWaiting: number;
  enqueued: number;
  completed: number;
  rejected: number;
  avgWaitMs: number;
  maxWaitMs: number;
  oldestWaitingMs: number;
}

export class BoundedQueue {
  private waiters: Array<{ resolve: () => void; priority: number; enqueuedAt: number }> = [];
  private running = 0;
  private enqueued = 0;
  private completed = 0;
  private rejected = 0;
  private totalWaitMs = 0;
  private maxWaitMs = 0;
  constructor(
    private readonly maxConcurrent: number,
    private readonly maxWaiting: number
  ) {}

  get waiting(): number {
    return this.waiters.length;
  }
  get active(): number {
    return this.running;
  }

  snapshot(now = Date.now()): QueueSnapshot {
    const oldest = this.waiters.reduce((min, w) => Math.min(min, w.enqueuedAt), Infinity);
    return {
      active: this.running,
      waiting: this.waiters.length,
      maxConcurrent: this.maxConcurrent,
      maxWaiting: this.maxWaiting,
      enqueued: this.enqueued,
      completed: this.completed,
      rejected: this.rejected,
      avgWaitMs: this.completed ? Math.round(this.totalWaitMs / this.completed) : 0,
      maxWaitMs: this.maxWaitMs,
      oldestWaitingMs: Number.isFinite(oldest) ? Math.max(0, now - oldest) : 0,
    };
  }

  async run<T>(fn: () => Promise<T>, priority = 0): Promise<T> {
    const enqueuedAt = Date.now();
    this.enqueued += 1;
    if (this.running >= this.maxConcurrent) {
      if (this.waiters.length >= this.maxWaiting && priority < 100) {
        this.rejected += 1;
        throw new Error(`Runner dispatch queue full (${this.maxWaiting} waiting); all runners saturated or offline`);
      }
      await new Promise<void>((resolve) => this.waiters.push({ resolve, priority, enqueuedAt }));
    }
    const waitMs = Date.now() - enqueuedAt;
    this.totalWaitMs += waitMs;
    this.maxWaitMs = Math.max(this.maxWaitMs, waitMs);
    this.running += 1;
    try {
      return await fn();
    } finally {
      this.running -= 1;
      this.completed += 1;
      // Highest priority first, with aging (+1 per 10 s waited) so previews
      // cannot starve behind a stream of production deploys.
      if (this.waiters.length) {
        const now = Date.now();
        let best = 0;
        let bestScore = -Infinity;
        this.waiters.forEach((w, i) => {
          const score = w.priority + (now - w.enqueuedAt) / 10_000;
          if (score > bestScore) { bestScore = score; best = i; }
        });
        this.waiters.splice(best, 1)[0].resolve();
      }
    }
  }
}

const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

/** Shared dispatch admission queue (RUNNER_DISPATCH_CONCURRENCY / _QUEUE_MAX). */
export const dispatchQueue = new BoundedQueue(
  envInt("RUNNER_DISPATCH_CONCURRENCY", 4),
  envInt("RUNNER_DISPATCH_QUEUE_MAX", 32)
);

// ─── Load serving: admission, priority, caps, replicas ──────────────────────

export type DeployPriority = "critical" | "production" | "preview" | "background";
export const PRIORITY_WEIGHT: Record<DeployPriority, number> = {
  critical: 100,
  production: 50,
  preview: 20,
  background: 0,
};

/** Prebuilt deploys skip the build, so they jump build queues (cheap to serve). */
export function deployPriority(input: {
  prebuilt?: boolean;
  environment?: string | null;
  explicit?: DeployPriority;
}): number {
  if (input.explicit) return PRIORITY_WEIGHT[input.explicit];
  if (input.prebuilt) return PRIORITY_WEIGHT.production + 30;
  return input.environment === "production" || !input.environment
    ? PRIORITY_WEIGHT.production
    : PRIORITY_WEIGHT.preview;
}

export interface AdmissionDecision {
  action: "accept" | "queue" | "reject";
  retryAfterSecs: number;
  reason: string;
}

/**
 * Admission control / backpressure: accept when a runner is eligible and the
 * queue is shallow, queue (bounded) under load, reject fast with Retry-After
 * when every runner is down or the queue is full — instead of accepting work
 * that will OOM a 1 GiB host or hang until the stuck timeout.
 */
export function admissionDecision(input: {
  eligibleRunners: number;
  totalRunners: number;
  queueWaiting: number;
  queueMax: number;
  priority?: number;
}): AdmissionDecision {
  const { eligibleRunners, totalRunners, queueWaiting, queueMax } = input;
  if (totalRunners > 0 && eligibleRunners === 0) {
    return { action: "reject", retryAfterSecs: 60, reason: "all runners offline or saturated" };
  }
  if (queueWaiting >= queueMax) {
    // Critical work may still queue by displacing nothing — it waits at head.
    if ((input.priority ?? 0) >= PRIORITY_WEIGHT.critical) {
      return { action: "queue", retryAfterSecs: 15, reason: "critical priority queued at head" };
    }
    return { action: "reject", retryAfterSecs: 30, reason: `dispatch queue full (${queueWaiting}/${queueMax})` };
  }
  if (queueWaiting > 0 || eligibleRunners <= 1) {
    return { action: "queue", retryAfterSecs: 5, reason: "queued behind in-flight deploys" };
  }
  return { action: "accept", retryAfterSecs: 0, reason: "capacity available" };
}

/**
 * Build memory cap from live free RAM: builds get at most half of free RAM
 * (runtime tenants + daemon keep the rest — build/runtime isolation), clamped
 * to [256, 2048] MiB. On the 913 MiB host with 52 MiB free this returns the
 * 256 MiB floor and admission should defer instead of building.
 */
export function buildMemoryCapMb(ramFreeMb: number | null | undefined): number {
  if (!ramFreeMb || !Number.isFinite(ramFreeMb)) return 512;
  return Math.max(256, Math.min(2048, Math.floor(ramFreeMb / 2)));
}

/** Runtime container cap: tier cap, but never more than 60% of host RAM. */
export function runtimeMemoryCapMb(tierCapMb: number, ramTotalMb: number | null | undefined): number {
  if (!ramTotalMb || !Number.isFinite(ramTotalMb)) return tierCapMb;
  return Math.max(128, Math.min(tierCapMb, Math.floor(ramTotalMb * 0.6)));
}

export interface ReplicaPlan {
  desired: number;
  /** Runner ids to place replicas on, spread least-loaded first, no repeats until exhausted. */
  placements: string[];
  /** True when desired replicas exceed eligible runners (serve degraded, don't fake it). */
  degraded: boolean;
}

/** Spread replicas across eligible runners; cap by pool size and a hard max. */
export function planReplicas(desired: number, ranked: RunnerNodeHealth[], maxReplicas = 8): ReplicaPlan {
  const want = Math.max(1, Math.min(Math.floor(desired) || 1, maxReplicas));
  const eligible = ranked.filter((r) => r.eligible);
  const placements: string[] = [];
  for (let i = 0; i < want && eligible.length > 0; i++) {
    placements.push(eligible[i % eligible.length].node.id);
  }
  return { desired: want, placements, degraded: placements.length < want || new Set(placements).size < Math.min(want, eligible.length) };
}
