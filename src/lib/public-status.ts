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

async function collectSignals(): Promise<StatusSignals> {
  const [dbOk, runner, appHealth, managedDb] = await Promise.all([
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
        const count = await db.databaseInstance.count({
          where: { status: { in: ["UNHEALTHY", "FAILED"] } },
        });
        return count > 0;
      } catch {
        return null;
      }
    })(),
  ]);

  return {
    dbOk,
    runnerStatus: runner?.status ?? null,
    tunnelStatus: runner?.tunnel?.status ?? null,
    appProbeAgeMinutes: appHealth.appProbeAgeMinutes,
    failingApps: appHealth.failingApps,
    managedDbRecordedFailure: managedDb,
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
