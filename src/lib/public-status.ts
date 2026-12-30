import { db } from "@/lib/db";
import { checkRunnerHealth } from "@/lib/orchestrator/runner-config";
import {
  buildPublicStatus,
  type PublicStatus,
  type StatusSignals,
} from "@/lib/public-status-core";

export type { ComponentState, PublicStatus } from "@/lib/public-status-core";

async function pingControlDb(): Promise<boolean | null> {
  try {
    await Promise.race([
      db.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000)),
    ]);
    return true;
  } catch {
    return false;
  }
}

async function fetchEdgeStatusFeed(): Promise<StatusSignals["edgeStatusFeed"]> {
  try {
    const res = await fetch("https://www.vercel-status.com/api/v2/status.json", {
      signal: AbortSignal.timeout(2000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { status?: { indicator?: string } };
    const indicator = data.status?.indicator;
    return indicator === "none" || indicator === "minor" || indicator === "major" || indicator === "critical"
      ? indicator
      : null;
  } catch {
    return null;
  }
}

async function collectSignals(): Promise<StatusSignals> {
  const [dbOk, runner, appHealth, managedDb, overdueCronJobs, edgeStatusFeed] = await Promise.all([
    pingControlDb(),
    checkRunnerHealth().catch(() => null),
    (async () => {
      try {
        const [agg, failing] = await Promise.all([
          db.deployment.aggregate({
            where: { status: "ACTIVE" },
            _max: { lastProbeAt: true },
          }),
          db.deployment.count({
            where: { status: "ACTIVE", healthFailures: { gt: 0 } },
          }),
        ]);
        const newest = agg._max.lastProbeAt;
        return {
          appProbeAgeMinutes: newest
            ? Math.max(0, (Date.now() - newest.getTime()) / 60_000)
            : null,
          failingApps: (failing === 0 ? "none" : failing <= 5 ? "some" : "many") as
            | "none"
            | "some"
            | "many",
        };
      } catch {
        return { appProbeAgeMinutes: null, failingApps: null };
      }
    })(),
    (async () => {
      try {
        const [failures, total, health, backup] = await Promise.all([
          db.databaseInstance.count({ where: { status: { in: ["UNHEALTHY", "FAILED"] } } }),
          db.databaseInstance.count(),
          db.databaseInstance.aggregate({ _max: { lastHealthAt: true } }),
          db.databaseBackup.aggregate({
            where: { status: "COMPLETED" },
            _max: { completedAt: true },
          }),
        ]);
        const newestHealth = health._max.lastHealthAt;
        const newestBackup = backup._max.completedAt;
        return {
          recordedFailure: failures > 0,
          exists: total > 0,
          healthAgeMinutes: newestHealth
            ? Math.max(0, (Date.now() - newestHealth.getTime()) / 60_000)
            : null,
          backupAgeDays: newestBackup
            ? Math.max(0, (Date.now() - newestBackup.getTime()) / 86_400_000)
            : null,
        };
      } catch {
        return { recordedFailure: null, exists: null, healthAgeMinutes: null, backupAgeDays: null };
      }
    })(),
    (async () => {
      try {
        const overdue = await db.cronJob.count({
          where: { enabled: true, nextRunAt: { lt: new Date(Date.now() - 15 * 60_000) } },
        });
        return (overdue === 0 ? "none" : overdue <= 5 ? "some" : "many") as
          | "none"
          | "some"
          | "many";
      } catch {
        return null;
      }
    })(),
    fetchEdgeStatusFeed(),
  ]);

  return {
    dbOk,
    runnerStatus: runner?.status ?? null,
    tunnelStatus: runner?.tunnel?.status ?? null,
    appProbeAgeMinutes: appHealth.appProbeAgeMinutes,
    failingApps: appHealth.failingApps,
    managedDbRecordedFailure: managedDb.recordedFailure,
    managedDbExists: managedDb.exists,
    managedDbHealthAgeMinutes: managedDb.healthAgeMinutes,
    managedDbBackupAgeDays: managedDb.backupAgeDays,
    overdueCronJobs,
    edgeStatusFeed,
  };
}

const CACHE_TTL_MS = 30_000;
let cache: { at: number; value: PublicStatus } | null = null;
let inFlight: Promise<PublicStatus> | null = null;

/** Cached (30 s, single-flight) public status. Never throws. */
export async function getPublicStatus(): Promise<PublicStatus> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const signals = await collectSignals().catch(
      (): StatusSignals => ({
        dbOk: null,
        runnerStatus: null,
        tunnelStatus: null,
        appProbeAgeMinutes: null,
        failingApps: null,
        managedDbRecordedFailure: null,
        managedDbExists: null,
        managedDbHealthAgeMinutes: null,
        managedDbBackupAgeDays: null,
        overdueCronJobs: null,
        edgeStatusFeed: null,
      }),
    );
    const value = buildPublicStatus(signals, new Date());
    cache = { at: Date.now(), value };
    return value;
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}
