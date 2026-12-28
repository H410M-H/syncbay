/**
 * Syncbay native services — Phase B / N0 foundation (pure logic, no DB).
 *
 * One ingest plane for Pulse analytics, Errors and Logs
 * (docs/strategy/native-services.md §2–§3): tenant ServiceKeys, a scrubbing
 * ingest gateway with a hard monthly quota, and an explicit paused state —
 * collection is never silently dropped. At the cap the gateway answers
 * 429 { status: "paused" } and counts the rejection so the dashboard can
 * show it; overage billing in Polar credits is Phase 6, not N0.
 */
import { createHash, randomBytes } from "node:crypto";
import { redactSecrets } from "@/lib/telemetry/redact";

export type ServiceKeyKind = "PUBLIC" | "SECRET" | "DSN";
export type TelemetryEventKind = "ANALYTICS" | "ERROR" | "LOG" | "CUSTOM";
/** CUSTOM events share the analytics allowance (no property-counting traps). */
export type QuotaBucket = "ANALYTICS" | "ERROR" | "LOG";

export const SERVICE_KEY_KINDS: ServiceKeyKind[] = ["PUBLIC", "SECRET", "DSN"];
export const TELEMETRY_EVENT_KINDS: TelemetryEventKind[] = ["ANALYTICS", "ERROR", "LOG", "CUSTOM"];

export const MAX_BATCH_EVENTS = 100;
export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_PAYLOAD_BYTES = 16 * 1024;
/** Best-effort per-key request ceiling (in-memory; quota is the hard cap). */
export const RATE_LIMIT_PER_MINUTE = 300;

const KEY_PREFIX: Record<ServiceKeyKind, string> = {
  PUBLIC: "sb_pub_",
  SECRET: "sb_sec_",
  DSN: "sb_dsn_",
};

/** Which event kinds each key kind may ingest. */
const KEY_KIND_EVENTS: Record<ServiceKeyKind, TelemetryEventKind[]> = {
  PUBLIC: ["ANALYTICS", "CUSTOM"],
  SECRET: ["ANALYTICS", "ERROR", "LOG", "CUSTOM"],
  DSN: ["ERROR", "LOG"],
};

export function keyKindAllows(keyKind: ServiceKeyKind, eventKind: TelemetryEventKind): boolean {
  return KEY_KIND_EVENTS[keyKind].includes(eventKind);
}

export function generateServiceKey(kind: ServiceKeyKind): { rawKey: string; keyHash: string; keyPrefix: string } {
  const rawKey = KEY_PREFIX[kind] + randomBytes(24).toString("hex");
  return { rawKey, keyHash: hashServiceKey(rawKey), keyPrefix: rawKey.slice(0, 11) + "…" + rawKey.slice(-4) };
}

export function hashServiceKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export function serviceKeyKindFromRaw(rawKey: string): ServiceKeyKind | null {
  for (const kind of SERVICE_KEY_KINDS) {
    if (rawKey.startsWith(KEY_PREFIX[kind])) return kind;
  }
  return null;
}

/**
 * Monthly hard caps per workspace (the free allowance in
 * native-services.md §2, scaled by plan). There is no overage billing yet,
 * so the cap is a pause, not a charge — for every plan.
 */
export interface QuotaCap {
  maxEvents: number;
  maxBytes: number;
}
const GB = 1024 * 1024 * 1024;
const PLAN_CAPS: Record<string, Record<QuotaBucket, QuotaCap>> = {
  free: {
    ANALYTICS: { maxEvents: 100_000, maxBytes: 2 * GB },
    ERROR: { maxEvents: 5_000, maxBytes: 512 * 1024 * 1024 },
    LOG: { maxEvents: 500_000, maxBytes: 1 * GB },
  },
  hobby: {
    ANALYTICS: { maxEvents: 500_000, maxBytes: 10 * GB },
    ERROR: { maxEvents: 25_000, maxBytes: 2 * GB },
    LOG: { maxEvents: 2_500_000, maxBytes: 5 * GB },
  },
  pro: {
    ANALYTICS: { maxEvents: 2_000_000, maxBytes: 40 * GB },
    ERROR: { maxEvents: 100_000, maxBytes: 8 * GB },
    LOG: { maxEvents: 10_000_000, maxBytes: 20 * GB },
  },
  max: {
    ANALYTICS: { maxEvents: 10_000_000, maxBytes: 200 * GB },
    ERROR: { maxEvents: 500_000, maxBytes: 40 * GB },
    LOG: { maxEvents: 50_000_000, maxBytes: 100 * GB },
  },
  team: {
    ANALYTICS: { maxEvents: 10_000_000, maxBytes: 200 * GB },
    ERROR: { maxEvents: 500_000, maxBytes: 40 * GB },
    LOG: { maxEvents: 50_000_000, maxBytes: 100 * GB },
  },
  enterprise: {
    ANALYTICS: { maxEvents: 50_000_000, maxBytes: 1024 * GB },
    ERROR: { maxEvents: 2_500_000, maxBytes: 200 * GB },
    LOG: { maxEvents: 250_000_000, maxBytes: 512 * GB },
  },
};

export function quotaBucketFor(kind: TelemetryEventKind): QuotaBucket {
  return kind === "CUSTOM" ? "ANALYTICS" : kind;
}

export function quotaCapFor(planKey: string | null | undefined, bucket: QuotaBucket, keyMonthlyQuota?: number | null): QuotaCap {
  const cap = (PLAN_CAPS[planKey ?? "free"] ?? PLAN_CAPS.free)[bucket];
  if (keyMonthlyQuota && keyMonthlyQuota > 0) {
    // A per-key cap can only tighten the plan cap, never raise it.
    return { maxEvents: Math.min(cap.maxEvents, keyMonthlyQuota), maxBytes: cap.maxBytes };
  }
  return cap;
}

/** UTC calendar-month period key, e.g. "2026-12". */
export function periodKeyFor(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function periodEndFor(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export type QuotaState = "ok" | "warn50" | "warn80" | "paused";

export function quotaState(usedEvents: number, usedBytes: number, cap: QuotaCap): { state: QuotaState; percent: number } {
  const percent = Math.max(
    cap.maxEvents > 0 ? (usedEvents / cap.maxEvents) * 100 : 100,
    cap.maxBytes > 0 ? (usedBytes / cap.maxBytes) * 100 : 100,
  );
  const state: QuotaState = percent >= 100 ? "paused" : percent >= 80 ? "warn80" : percent >= 50 ? "warn50" : "ok";
  return { state, percent: Math.round(percent * 10) / 10 };
}

/** Origin allowlist for PUBLIC keys: exact origins or `*.example.com`. */
export function originAllowed(origin: string | null, allowedOrigins: string[]): boolean {
  if (allowedOrigins.length === 0) return true;
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  return allowedOrigins.some((entry) => {
    const rule = entry.trim().toLowerCase();
    if (!rule) return false;
    if (rule.startsWith("*.")) return host === rule.slice(2) || host.endsWith(rule.slice(1));
    try {
      return new URL(rule.includes("://") ? rule : `https://${rule}`).host.toLowerCase() === host;
    } catch {
      return rule === host;
    }
  });
}

const BOT_UA = /(bot|crawler|spider|slurp|bingpreview|headlesschrome|lighthouse|pingdom|uptimerobot)/i;
export function isBotUserAgent(userAgent: string | null): boolean {
  return Boolean(userAgent && BOT_UA.test(userAgent));
}

// ─── Payload scrubbing ───────────────────────────────────────────────────────

const SENSITIVE_KEY =
  /(password|passwd|secret|token|authorization|cookie|api[-_]?key|dsn|database[-_]?url|private|credential|session|email|(^|[-_])ip($|[-_])|ip[-_]?address)/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function scrubString(value: string): string {
  return redactSecrets(value)
    .replace(EMAIL, "[email]")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[redacted]")
    .slice(0, 2000);
}

/** Deep-scrub an event payload: secrets/PII out, size and depth capped. */
export function scrubPayload(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (typeof value === "string") return scrubString(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => scrubPayload(item, depth + 1));
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 100);
    return Object.fromEntries(
      entries.map(([k, v]) => [k.slice(0, 128), SENSITIVE_KEY.test(k) ? "[redacted]" : scrubPayload(v, depth + 1)]),
    );
  }
  return null;
}

// ─── Event validation ────────────────────────────────────────────────────────

export interface IngestEvent {
  kind: TelemetryEventKind;
  name: string;
  payload: Record<string, unknown>;
  payloadBytes: number;
  idempotencyKey: string | null;
  occurredAt: Date;
}

const EVENT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export function parseIngestBody(
  body: unknown,
  now: Date,
): { events: IngestEvent[] } | { error: string } {
  const list: unknown[] = Array.isArray(body)
    ? body
    : body && typeof body === "object" && Array.isArray((body as { events?: unknown }).events)
      ? ((body as { events: unknown[] }).events)
      : body && typeof body === "object"
        ? [body]
        : [];
  if (list.length === 0) return { error: "Expected an event object, an array, or { events: [...] }." };
  if (list.length > MAX_BATCH_EVENTS) return { error: `Batch too large: max ${MAX_BATCH_EVENTS} events per request.` };

  const events: IngestEvent[] = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i] as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") return { error: `events[${i}] must be an object.` };
    const kind = typeof raw.kind === "string" ? raw.kind.toUpperCase() : "CUSTOM";
    if (!TELEMETRY_EVENT_KINDS.includes(kind as TelemetryEventKind)) {
      return { error: `events[${i}].kind must be one of ${TELEMETRY_EVENT_KINDS.join(", ")}.` };
    }
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!EVENT_NAME.test(name)) {
      return { error: `events[${i}].name must match [A-Za-z0-9_.:-]{1,128}.` };
    }
    const payload = scrubPayload(raw.payload ?? {}) as Record<string, unknown>;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { error: `events[${i}].payload must be an object.` };
    }
    const payloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    if (payloadBytes > MAX_PAYLOAD_BYTES) {
      return { error: `events[${i}].payload exceeds ${MAX_PAYLOAD_BYTES} bytes after scrubbing.` };
    }
    let occurredAt = now;
    if (raw.occurredAt !== undefined) {
      const parsed = new Date(String(raw.occurredAt));
      if (Number.isNaN(parsed.getTime())) return { error: `events[${i}].occurredAt is not a valid date.` };
      // Clamp clock skew / backfill abuse to a 7-day window.
      const min = now.getTime() - 7 * 24 * 3600 * 1000;
      const max = now.getTime() + 5 * 60 * 1000;
      occurredAt = new Date(Math.min(Math.max(parsed.getTime(), min), max));
    }
    const idempotencyKey =
      typeof raw.idempotencyKey === "string" && raw.idempotencyKey.trim()
        ? raw.idempotencyKey.trim().slice(0, 128)
        : null;
    events.push({ kind: kind as TelemetryEventKind, name, payload, payloadBytes, idempotencyKey, occurredAt });
  }
  return { events };
}

// ─── Rollups & retention ─────────────────────────────────────────────────────

export type RollupGranularity = "hourly" | "daily";

export function bucketStartFor(date: Date, granularity: RollupGranularity): Date {
  const d = new Date(date);
  d.setUTCMinutes(0, 0, 0);
  if (granularity === "daily") d.setUTCHours(0);
  return d;
}

export interface RollupRow {
  workspaceId: string;
  projectId: string;
  serviceId: string;
  kind: TelemetryEventKind;
  granularity: RollupGranularity;
  bucketStart: Date;
  eventName: string;
  eventCount: number;
  payloadBytes: number;
}

/** Aggregate raw events into rollup rows (pure; the store feeds it SQL groups). */
export function aggregateRollups(
  rows: Array<{
    workspaceId: string;
    projectId: string | null;
    serviceId: string | null;
    kind: TelemetryEventKind;
    name: string;
    payloadBytes: number;
    receivedAt: Date;
    count?: number;
  }>,
  granularity: RollupGranularity,
): RollupRow[] {
  const map = new Map<string, RollupRow>();
  for (const row of rows) {
    const bucketStart = bucketStartFor(row.receivedAt, granularity);
    const projectId = row.projectId ?? "";
    const serviceId = row.serviceId ?? "";
    const key = [row.workspaceId, projectId, serviceId, row.kind, bucketStart.toISOString(), row.name].join("|");
    const existing = map.get(key);
    const count = row.count ?? 1;
    if (existing) {
      existing.eventCount += count;
      existing.payloadBytes += row.payloadBytes;
    } else {
      map.set(key, {
        workspaceId: row.workspaceId,
        projectId,
        serviceId,
        kind: row.kind,
        granularity,
        bucketStart,
        eventName: row.name,
        eventCount: count,
        payloadBytes: row.payloadBytes,
      });
    }
  }
  return [...map.values()];
}

/** Raw-event retention by kind (days); rollups outlive raw events. */
export const RETENTION_DAYS: Record<TelemetryEventKind, number> = {
  LOG: 7,
  ERROR: 30,
  ANALYTICS: 90,
  CUSTOM: 90,
};
export const HOURLY_ROLLUP_RETENTION_DAYS = 90;
export const DAILY_ROLLUP_RETENTION_DAYS = 400;

export function retentionCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 3600 * 1000);
}
