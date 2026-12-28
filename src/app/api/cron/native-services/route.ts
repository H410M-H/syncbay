import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/crons/cron-auth";
import { runRetention, runRollups } from "@/lib/native-services/store";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Native-services rollups + retention sweep (N0.2). Same cron auth as
 * /api/cron/sweep. Schedule hourly (EventBridge / runner cron): rollups are
 * idempotent recomputes, retention deletes raw events past their kind's
 * window (LOG 7d, ERROR 30d, ANALYTICS/CUSTOM 90d) and old rollups.
 */
export async function GET(req: NextRequest) {
  if (!isAuthorizedCronRequest(req.headers)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const now = new Date();
  const rollups = await runRollups(now);
  const retention = await runRetention(now);
  return NextResponse.json({ ok: true, at: now.toISOString(), rollups, retention });
}
