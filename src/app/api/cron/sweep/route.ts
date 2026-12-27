import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/crons/cron-auth";
import { sleepIdleServices } from "@/lib/scale/idle-sleeper";
import { enforceSpendingCaps, writeUsageRecords } from "@/lib/usage/metering";
import { purgeOldLogs } from "@/lib/telemetry/log-store";
import { purgeOldSamples } from "@/lib/telemetry/metrics-sampler";
import { purgeOldTraffic } from "@/lib/telemetry/traffic-sampler";
import { runMonthlyInvoicingIfDue } from "@/lib/billing/invoicing";
import { runPastDueDunning } from "@/lib/billing/dunning";
import { runPastDueDunning } from "@/lib/billing/dunning";
import { runPastDueDunning } from "@/lib/billing/dunning";
import { runDatabaseBackups } from "@/lib/database/backup";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const LOG_RETENTION_DAYS = 30;
const METRIC_RETENTION_DAYS = 35;
const TRAFFIC_RETENTION_DAYS = 35;

async function step<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (err) {
    return { error: (err as Error)?.message || String(err) };
  }
}

/** Day-of-week gate: returns true only on UTC Sunday (0) for weekly tasks. */
function isWeeklyRun(now = new Date()): boolean {
  return now.getUTCDay() === 0 && now.getUTCHours() >= 2;
}

/** Every 15 minutes (EventBridge Scheduler): idle sleep, hourly usage records, spending caps, monthly invoices, retention. */
export async function GET(req: NextRequest) {
  if (!isAuthorizedCronRequest(req.headers)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const now = new Date();
  const idle = await step(() => sleepIdleServices());
  const usage = await step(() => writeUsageRecords());
  const spendingCaps = await step(() => enforceSpendingCaps());
  const invoicing = await step(() => runMonthlyInvoicingIfDue(now));
  // Past-due dunning (daily notify in 10-day grace, downgrade after grace).
  // Also exposed as /api/cron/dunning for a daily EventBridge schedule;
  // the once-per-day marker makes this 15-minute invocation idempotent.
  const dunning = await step(() => runPastDueDunning({ now }));
  // Past-due dunning (daily notify in 10-day grace, downgrade after grace).
  // Also exposed as /api/cron/dunning for a daily EventBridge schedule;
  // the once-per-day marker makes this 15-minute invocation idempotent.
  const dunning = await step(() => runPastDueDunning({ now }));
  // Past-due dunning (daily notify in 10-day grace, downgrade after grace).
  // Also exposed as /api/cron/dunning for a daily EventBridge schedule;
  // the once-per-day marker makes this 15-minute invocation idempotent.
  const dunning = await step(() => runPastDueDunning({ now }));
  // Weekly database backups (Sunday from 02:00 UTC).
  const backups = isWeeklyRun(now)
    ? await step(() => runDatabaseBackups())
    : { skipped: true };
  const retention = await step(async () => ({
    logs: await purgeOldLogs(LOG_RETENTION_DAYS),
    samples: await purgeOldSamples(METRIC_RETENTION_DAYS),
    traffic: await purgeOldTraffic(TRAFFIC_RETENTION_DAYS),
  }));
  return NextResponse.json({ ok: true, at: now.toISOString(), idle, usage, spendingCaps, invoicing, dunning, backups, retention });
}
