/**
 * Syncbay native services — N0 store (DB side of the ingest plane).
 *
 * Quota enforcement is atomic: the monthly usage row is incremented with a
 * conditional update (`accepted <= cap - batch`), so concurrent requests
 * cannot overshoot the hard cap. A batch that would cross the cap is
 * rejected whole, counted as rejected, and marks the bucket paused —
 * visible in the dashboard and in the 429 body, never a silent drop.
 */
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { workspacePlan } from "@/lib/billing/plan-limits";
import {
  aggregateRollups,
  bucketStartFor,
  DAILY_ROLLUP_RETENTION_DAYS,
  hashServiceKey,
  HOURLY_ROLLUP_RETENTION_DAYS,
  periodEndFor,
  periodKeyFor,
  quotaBucketFor,
  quotaCapFor,
  quotaState,
  RETENTION_DAYS,
  retentionCutoff,
  TELEMETRY_EVENT_KINDS,
  type IngestEvent,
  type QuotaBucket,
  type RollupGranularity,
  type ServiceKeyKind,
  type TelemetryEventKind,
} from "./core";

export interface AuthenticatedServiceKey {
  id: string;
  workspaceId: string;
  projectId: string | null;
  serviceId: string | null;
  kind: ServiceKeyKind;
  environment: string;
  allowedOrigins: string[];
  monthlyQuota: number | null;
}

export async function authenticateServiceKey(rawKey: string): Promise<AuthenticatedServiceKey | null> {
  const key = await db.serviceKey.findUnique({ where: { keyHash: hashServiceKey(rawKey) } });
  if (!key || key.revokedAt) return null;
  const workspace = await db.workspace.findUnique({
    where: { id: key.workspaceId },
    select: { suspendedAt: true },
  });
  if (!workspace || workspace.suspendedAt) return null;
  void db.serviceKey
    .update({ where: { id: key.id }, data: { lastUsedAt: new Date() } })
    .catch(() => null);
  return {
    id: key.id,
    workspaceId: key.workspaceId,
    projectId: key.projectId,
    serviceId: key.serviceId,
    kind: key.kind,
    environment: key.environment,
    allowedOrigins: key.allowedOrigins,
    monthlyQuota: key.monthlyQuota,
  };
}

export interface BucketUsage {
  bucket: QuotaBucket;
  periodKey: string;
  periodEnd: string;
  usedEvents: number;
  usedBytes: number;
  maxEvents: number;
  maxBytes: number;
  rejectedEvents: number;
  percent: number;
  state: "ok" | "warn50" | "warn80" | "paused";
  pausedAt: string | null;
}

export async function quotaStatus(workspaceId: string, now = new Date()): Promise<BucketUsage[]> {
  const plan = await workspacePlan(db, workspaceId);
  const periodKey = periodKeyFor(now);
  const rows = await db.nativeIngestUsage.findMany({ where: { workspaceId, periodKey } });
  return (["ANALYTICS", "ERROR", "LOG"] as QuotaBucket[]).map((bucket) => {
    const cap = quotaCapFor(plan.key, bucket);
    const row = rows.find((r) => r.kind === bucket);
    const usedEvents = row?.acceptedCount ?? 0;
    const usedBytes = Number(row?.acceptedBytes ?? 0n);
    const { state, percent } = quotaState(usedEvents, usedBytes, cap);
    return {
      bucket,
      periodKey,
      periodEnd: periodEndFor(now).toISOString(),
      usedEvents,
      usedBytes,
      maxEvents: cap.maxEvents,
      maxBytes: cap.maxBytes,
      rejectedEvents: row?.rejectedCount ?? 0,
      percent,
      state: row?.pausedAt && state !== "paused" ? "paused" : state,
      pausedAt: row?.pausedAt?.toISOString() ?? null,
    };
  });
}

export type IngestResult =
  | { status: "accepted"; accepted: number; duplicates: number; usage: BucketUsage[] }
  | { status: "paused"; rejected: number; pausedBuckets: QuotaBucket[]; usage: BucketUsage[] };

class QuotaPaused extends Error {
  constructor(public buckets: QuotaBucket[]) {
    super("quota paused");
  }
}

export async function ingestEvents(
  key: AuthenticatedServiceKey,
  events: IngestEvent[],
  now = new Date(),
): Promise<IngestResult> {
  const plan = await workspacePlan(db, key.workspaceId);
  const periodKey = periodKeyFor(now);

  // Idempotency: already-stored keys are acknowledged, not re-counted.
  const idemKeys = events.map((e) => e.idempotencyKey).filter((k): k is string => Boolean(k));
  const existing = idemKeys.length
    ? await db.telemetryEvent.findMany({
        where: { serviceKeyId: key.id, idempotencyKey: { in: idemKeys } },
        select: { idempotencyKey: true },
      })
    : [];
  const seen = new Set(existing.map((e) => e.idempotencyKey));
  const fresh = events.filter((e) => !e.idempotencyKey || !seen.has(e.idempotencyKey));
  const duplicates = events.length - fresh.length;
  if (fresh.length === 0) {
    return { status: "accepted", accepted: 0, duplicates, usage: await quotaStatus(key.workspaceId, now) };
  }

  const byBucket = new Map<QuotaBucket, { count: number; bytes: number }>();
  for (const event of fresh) {
    const bucket = quotaBucketFor(event.kind);
    const agg = byBucket.get(bucket) ?? { count: 0, bytes: 0 };
    agg.count += 1;
    agg.bytes += event.payloadBytes;
    byBucket.set(bucket, agg);
  }

  try {
    const accepted = await db.$transaction(async (tx) => {
      for (const [bucket, agg] of byBucket) {
        const cap = quotaCapFor(plan.key, bucket, key.monthlyQuota);
        const row = await tx.nativeIngestUsage.upsert({
          where: { workspaceId_periodKey_kind: { workspaceId: key.workspaceId, periodKey, kind: bucket } },
          create: { workspaceId: key.workspaceId, periodKey, kind: bucket },
          update: {},
        });
        const updated = await tx.nativeIngestUsage.updateMany({
          where: {
            id: row.id,
            acceptedCount: { lte: cap.maxEvents - agg.count },
            acceptedBytes: { lte: BigInt(cap.maxBytes - agg.bytes) },
          },
          data: {
            acceptedCount: { increment: agg.count },
            acceptedBytes: { increment: BigInt(agg.bytes) },
          },
        });
        if (updated.count === 0) throw new QuotaPaused([bucket]);
      }
      const inserted = await tx.telemetryEvent.createMany({
        data: fresh.map((event) => ({
          workspaceId: key.workspaceId,
          projectId: key.projectId,
          serviceId: key.serviceId,
          serviceKeyId: key.id,
          kind: event.kind,
          name: event.name,
          environment: key.environment,
          payload: event.payload as Prisma.InputJsonValue,
          payloadBytes: event.payloadBytes,
          idempotencyKey: event.idempotencyKey,
          occurredAt: event.occurredAt,
          receivedAt: now,
        })),
        skipDuplicates: true,
      });
      // A concurrent duplicate insert means quota was over-counted; refund it.
      if (inserted.count < fresh.length) {
        const shortfall = fresh.length - inserted.count;
        const firstBucket = quotaBucketFor(fresh[0].kind);
        await tx.nativeIngestUsage.updateMany({
          where: { workspaceId: key.workspaceId, periodKey, kind: firstBucket },
          data: { acceptedCount: { decrement: shortfall } },
        });
      }
      return inserted.count;
    });
    return {
      status: "accepted",
      accepted,
      duplicates: duplicates + (fresh.length - accepted),
      usage: await quotaStatus(key.workspaceId, now),
    };
  } catch (err) {
    if (!(err instanceof QuotaPaused)) throw err;
    // Record the rejection so the pause is visible, then report it.
    for (const [bucket, agg] of byBucket) {
      await db.nativeIngestUsage.upsert({
        where: { workspaceId_periodKey_kind: { workspaceId: key.workspaceId, periodKey, kind: bucket } },
        create: {
          workspaceId: key.workspaceId,
          periodKey,
          kind: bucket,
          rejectedCount: agg.count,
          rejectedBytes: BigInt(agg.bytes),
          pausedAt: err.buckets.includes(bucket) ? now : null,
          lastRejectedAt: now,
        },
        update: {
          rejectedCount: { increment: agg.count },
          rejectedBytes: { increment: BigInt(agg.bytes) },
          lastRejectedAt: now,
        },
      });
      if (err.buckets.includes(bucket)) {
        await db.nativeIngestUsage.updateMany({
          where: { workspaceId: key.workspaceId, periodKey, kind: bucket, pausedAt: null },
          data: { pausedAt: now },
        });
      }
    }
    return {
      status: "paused",
      rejected: fresh.length,
      pausedBuckets: err.buckets,
      usage: await quotaStatus(key.workspaceId, now),
    };
  }
}

// ─── Rollups & retention (cron) ──────────────────────────────────────────────

interface RawGroup {
  workspaceId: string;
  projectId: string | null;
  serviceId: string | null;
  kind: TelemetryEventKind;
  name: string;
  bucketStart: Date;
  eventCount: bigint;
  payloadBytes: bigint;
}

async function rollupWindow(granularity: RollupGranularity, since: Date): Promise<number> {
  const unit = granularity === "hourly" ? "hour" : "day";
  const groups = await db.$queryRaw<RawGroup[]>`
    SELECT "workspaceId", "projectId", "serviceId", "kind", "name",
           date_trunc(${unit}, "receivedAt") AS "bucketStart",
           COUNT(*)::bigint AS "eventCount",
           COALESCE(SUM("payloadBytes"), 0)::bigint AS "payloadBytes"
    FROM "telemetry_events"
    WHERE "receivedAt" >= ${since}
    GROUP BY "workspaceId", "projectId", "serviceId", "kind", "name", date_trunc(${unit}, "receivedAt")`;
  const rows = aggregateRollups(
    groups.map((g) => ({
      workspaceId: g.workspaceId,
      projectId: g.projectId,
      serviceId: g.serviceId,
      kind: g.kind,
      name: g.name,
      payloadBytes: Number(g.payloadBytes),
      receivedAt: g.bucketStart,
      count: Number(g.eventCount),
    })),
    granularity,
  );
  for (const row of rows) {
    await db.telemetryRollup.upsert({
      where: {
        workspaceId_projectId_serviceId_granularity_bucketStart_kind_eventName: {
          workspaceId: row.workspaceId,
          projectId: row.projectId,
          serviceId: row.serviceId,
          granularity: row.granularity,
          bucketStart: row.bucketStart,
          kind: row.kind,
          eventName: row.eventName,
        },
      },
      create: { ...row, payloadBytes: BigInt(row.payloadBytes) },
      update: { eventCount: row.eventCount, payloadBytes: BigInt(row.payloadBytes) },
    });
  }
  return rows.length;
}

/**
 * Recompute recent rollup buckets from raw events (idempotent upserts, so a
 * missed or repeated cron run converges). Hourly covers 49h, daily 8 days.
 */
export async function runRollups(now = new Date()): Promise<{ hourly: number; daily: number }> {
  const hourlySince = bucketStartFor(new Date(now.getTime() - 49 * 3600 * 1000), "hourly");
  const dailySince = bucketStartFor(new Date(now.getTime() - 8 * 24 * 3600 * 1000), "daily");
  const hourly = await rollupWindow("hourly", hourlySince);
  const daily = await rollupWindow("daily", dailySince);
  return { hourly, daily };
}

export async function runRetention(now = new Date()): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {};
  for (const kind of TELEMETRY_EVENT_KINDS) {
    const res = await db.telemetryEvent.deleteMany({
      where: { kind, receivedAt: { lt: retentionCutoff(now, RETENTION_DAYS[kind]) } },
    });
    deleted[`events_${kind.toLowerCase()}`] = res.count;
  }
  deleted.hourly_rollups = (
    await db.telemetryRollup.deleteMany({
      where: { granularity: "hourly", bucketStart: { lt: retentionCutoff(now, HOURLY_ROLLUP_RETENTION_DAYS) } },
    })
  ).count;
  deleted.daily_rollups = (
    await db.telemetryRollup.deleteMany({
      where: { granularity: "daily", bucketStart: { lt: retentionCutoff(now, DAILY_ROLLUP_RETENTION_DAYS) } },
    })
  ).count;
  // Usage counters: keep 13 months for billing history, then drop.
  const usageCutoff = periodKeyFor(new Date(now.getTime() - 13 * 31 * 24 * 3600 * 1000));
  deleted.usage_counters = (
    await db.nativeIngestUsage.deleteMany({ where: { periodKey: { lt: usageCutoff } } })
  ).count;
  return deleted;
}
