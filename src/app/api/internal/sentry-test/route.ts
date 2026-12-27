import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import * as Sentry from "@sentry/nextjs";
import { authOptions } from "@/lib/auth";
import { isAuthorizedCronRequest } from "@/lib/crons/cron-auth";
import { getStaffIdentity } from "@/lib/admin/staff";

export const dynamic = "force-dynamic";

/**
 * Guarded Sentry ingestion test (Phase A).
 * POST with `Authorization: Bearer <CRON_SECRET>` or a SUPER_ADMIN session.
 * Captures one clearly-labelled test error through the normal scrubbed
 * pipeline and returns the Sentry event id so ingestion can be confirmed
 * in the Sentry UI. Unauthenticated calls get 401 and capture nothing.
 */
export async function POST(req: Request) {
  let authorized = isAuthorizedCronRequest(req.headers);
  if (!authorized) {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    const staff = userId ? await getStaffIdentity(userId) : null;
    authorized = staff?.role === "SUPER_ADMIN";
  }
  if (!authorized) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  if (!process.env.SENTRY_DSN) {
    return NextResponse.json(
      { ok: false, error: "SENTRY_DSN is not configured; Sentry is disabled" },
      { status: 503 },
    );
  }
  const eventId = Sentry.captureException(
    new Error("Syncbay Sentry test error (guarded trigger, safe to resolve)"),
    { tags: { syncbay_test: "sentry-ingestion" } },
  );
  await Sentry.flush(5000);
  return NextResponse.json(
    { ok: true, eventId, note: "Confirm this event id in the Sentry UI; PII scrubbing applies." },
    { headers: { "Cache-Control": "no-store" } },
  );
}
