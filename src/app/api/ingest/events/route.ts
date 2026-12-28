import { NextRequest, NextResponse } from "next/server";
import {
  isBotUserAgent,
  keyKindAllows,
  MAX_BODY_BYTES,
  originAllowed,
  parseIngestBody,
  RATE_LIMIT_PER_MINUTE,
} from "@/lib/native-services/core";
import { authenticateServiceKey, ingestEvents } from "@/lib/native-services/store";

export const dynamic = "force-dynamic";

/**
 * Native-services ingest gateway (N0.1): POST /api/ingest/events
 * Auth: `Authorization: Bearer sb_pub_…|sb_sec_…|sb_dsn_…` or
 * `x-syncbay-key: …` (browser public keys). Body: one event, an array, or
 * { events: [...] } (max 100). Payloads are scrubbed of secrets/PII before
 * storage. At the monthly hard cap the answer is 429 with
 * { status: "paused", … } and the rejection is counted — never a silent drop.
 */

// Best-effort per-key spike cap; the monthly quota in the DB is the hard cap.
const windows = new Map<string, { minute: number; count: number }>();
function rateLimited(keyId: string, now: Date): boolean {
  const minute = Math.floor(now.getTime() / 60_000);
  const entry = windows.get(keyId);
  if (!entry || entry.minute !== minute) {
    windows.set(keyId, { minute, count: 1 });
    if (windows.size > 10_000) windows.clear();
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT_PER_MINUTE;
}

function corsHeaders(req: NextRequest): Record<string, string> {
  const origin = req.headers.get("origin");
  return origin
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, content-type, x-syncbay-key",
        Vary: "Origin",
      }
    : {};
}

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

export async function POST(req: NextRequest) {
  const now = new Date();
  const cors = corsHeaders(req);
  const rawKey =
    (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim() ||
    (req.headers.get("x-syncbay-key") || "").trim();
  if (!rawKey) {
    return NextResponse.json(
      { error: "Missing service key. Send Authorization: Bearer <key> or x-syncbay-key." },
      { status: 401, headers: cors },
    );
  }
  const key = await authenticateServiceKey(rawKey);
  if (!key) {
    return NextResponse.json({ error: "Invalid or revoked service key" }, { status: 401, headers: cors });
  }
  if (key.kind === "PUBLIC" && !originAllowed(req.headers.get("origin"), key.allowedOrigins)) {
    return NextResponse.json(
      { error: "Origin is not in this public key's allowlist" },
      { status: 403, headers: cors },
    );
  }
  if (rateLimited(key.id, now)) {
    return NextResponse.json(
      { status: "rate_limited", error: `Rate limit exceeded (${RATE_LIMIT_PER_MINUTE} requests/minute per key). Retry after the current minute.` },
      { status: 429, headers: { ...cors, "Retry-After": "60" } },
    );
  }
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json({ error: `Body exceeds ${MAX_BODY_BYTES} bytes` }, { status: 413, headers: cors });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400, headers: cors });
  }
  const parsed = parseIngestBody(body, now);
  if ("error" in parsed) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: cors });
  }
  const disallowed = parsed.events.find((e) => !keyKindAllows(key.kind, e.kind));
  if (disallowed) {
    return NextResponse.json(
      { error: `${key.kind} keys cannot ingest ${disallowed.kind} events` },
      { status: 403, headers: cors },
    );
  }
  if (
    key.kind === "PUBLIC" &&
    parsed.events.every((e) => e.kind === "ANALYTICS") &&
    isBotUserAgent(req.headers.get("user-agent"))
  ) {
    return NextResponse.json({ status: "filtered", reason: "bot", accepted: 0 }, { status: 202, headers: cors });
  }

  const result = await ingestEvents(key, parsed.events, now);
  if (result.status === "paused") {
    const paused = result.usage.filter((u) => result.pausedBuckets.includes(u.bucket));
    const retryAfter = Math.max(
      60,
      Math.floor((new Date(paused[0]?.periodEnd ?? now).getTime() - now.getTime()) / 1000),
    );
    return NextResponse.json(
      {
        status: "paused",
        reason: "quota_exceeded",
        message:
          "Monthly native-services quota reached; collection is paused (not silently dropped) until the next period or a plan upgrade. Rejected events are counted in Dashboard → Native Services.",
        rejected: result.rejected,
        pausedBuckets: result.pausedBuckets,
        usage: result.usage,
      },
      { status: 429, headers: { ...cors, "Retry-After": String(retryAfter) } },
    );
  }
  const worstPercent = Math.max(0, ...result.usage.map((u) => u.percent));
  return NextResponse.json(
    { status: "accepted", accepted: result.accepted, duplicates: result.duplicates, usage: result.usage },
    { status: 202, headers: { ...cors, "x-syncbay-quota-used-percent": String(worstPercent) } },
  );
}
