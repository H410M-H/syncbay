import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/crons/cron-auth";
import { runPastDueDunning } from "@/lib/billing/dunning";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Daily (EventBridge Scheduler): past-due dunning — notify owners/admins
 * once per day during the 10-day grace, keep services stopped, downgrade
 * to Free after grace. Idempotent; also invoked from the sweep cron.
 */
export async function GET(req: NextRequest) {
  if (!isAuthorizedCronRequest(req.headers)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await runPastDueDunning();
  return NextResponse.json({ ok: true, ...result });
}
