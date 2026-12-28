import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  aggregateRollups,
  bucketStartFor,
  generateServiceKey,
  hashServiceKey,
  isBotUserAgent,
  keyKindAllows,
  originAllowed,
  parseIngestBody,
  periodKeyFor,
  quotaBucketFor,
  quotaCapFor,
  quotaState,
  retentionCutoff,
  scrubPayload,
  serviceKeyKindFromRaw,
} from "../src/lib/native-services/core";

const now = new Date("2026-12-28T12:34:56Z");

// Keys: prefixed by kind, only the hash is stored, prefix is display-safe.
for (const kind of ["PUBLIC", "SECRET", "DSN"] as const) {
  const { rawKey, keyHash, keyPrefix } = generateServiceKey(kind);
  assert.equal(serviceKeyKindFromRaw(rawKey), kind);
  assert.equal(keyHash, hashServiceKey(rawKey));
  assert(!keyPrefix.includes(rawKey.slice(11, -4)), "prefix must not leak the secret body");
  assert.notEqual(generateServiceKey(kind).rawKey, rawKey);
}
assert.equal(serviceKeyKindFromRaw("sb_live_abc"), null);

// Key-kind event permissions.
assert(keyKindAllows("PUBLIC", "ANALYTICS") && !keyKindAllows("PUBLIC", "ERROR"));
assert(keyKindAllows("DSN", "ERROR") && keyKindAllows("DSN", "LOG") && !keyKindAllows("DSN", "ANALYTICS"));
assert(keyKindAllows("SECRET", "LOG"));

// Quota: free allowance from the roadmap, CUSTOM shares analytics,
// per-key caps only tighten, 50/80/100% states.
assert.equal(quotaBucketFor("CUSTOM"), "ANALYTICS");
assert.equal(quotaCapFor("free", "ANALYTICS").maxEvents, 100_000);
assert.equal(quotaCapFor("free", "ERROR").maxEvents, 5_000);
assert.equal(quotaCapFor("free", "LOG").maxBytes, 1024 * 1024 * 1024);
assert.equal(quotaCapFor("free", "ANALYTICS", 10).maxEvents, 10);
assert.equal(quotaCapFor("free", "ANALYTICS", 999_999).maxEvents, 100_000, "per-key cap cannot raise plan cap");
assert.equal(quotaCapFor("nonsense", "ERROR").maxEvents, 5_000, "unknown plan falls back to free");
const cap = quotaCapFor("free", "ANALYTICS");
assert.equal(quotaState(10, 0, cap).state, "ok");
assert.equal(quotaState(50_000, 0, cap).state, "warn50");
assert.equal(quotaState(80_000, 0, cap).state, "warn80");
assert.equal(quotaState(100_000, 0, cap).state, "paused");
assert.equal(periodKeyFor(now), "2026-12");

// Origin allowlist (public keys).
assert(originAllowed("https://anything.example", []));
assert(originAllowed("https://app.example.com", ["https://app.example.com"]));
assert(originAllowed("https://deep.app.example.com", ["*.example.com"]));
assert(!originAllowed("https://evil.example.net", ["*.example.com"]));
assert(!originAllowed(null, ["https://app.example.com"]));
assert(isBotUserAgent("Googlebot/2.1") && !isBotUserAgent("Mozilla/5.0"));

// Scrubbing: sensitive keys, emails and bearer tokens never stored.
const scrubbed = JSON.stringify(
  scrubPayload({
    password: "hunter2",
    api_key: "sk-123",
    nested: { email: "user@example.com", note: "mail user@example.com Bearer abc.def" },
    ip_address: "203.0.113.7",
    ok: "visible",
  }),
);
assert(!scrubbed.includes("hunter2") && !scrubbed.includes("sk-123"));
assert(!scrubbed.includes("user@example.com") && !scrubbed.includes("abc.def"));
assert(!scrubbed.includes("203.0.113.7"));
assert(scrubbed.includes("visible"));

// Ingest parsing: single/batch, validation, scrubbed payload, clamped time.
const single = parseIngestBody({ kind: "error", name: "TypeError", payload: { token: "x" } }, now);
assert("events" in single && single.events[0].kind === "ERROR");
assert("events" in single && JSON.stringify(single.events[0].payload).includes("[redacted]"));
const batch = parseIngestBody({ events: [{ name: "pageview" }, { name: "click", idempotencyKey: "k1" }] }, now);
assert("events" in batch && batch.events.length === 2 && batch.events[1].idempotencyKey === "k1");
assert("error" in parseIngestBody({ events: [] }, now));
assert("error" in parseIngestBody({ name: "bad name!" }, now));
assert("error" in parseIngestBody({ kind: "NOPE", name: "x" }, now));
assert("error" in parseIngestBody({ events: Array.from({ length: 101 }, () => ({ name: "x" })) }, now));
const clamped = parseIngestBody({ name: "old", occurredAt: "2020-01-01T00:00:00Z" }, now);
assert("events" in clamped && clamped.events[0].occurredAt.getTime() === now.getTime() - 7 * 24 * 3600 * 1000);

// Rollups: hourly/daily buckets aggregate by tenant/kind/name.
assert.equal(bucketStartFor(now, "hourly").toISOString(), "2026-12-28T12:00:00.000Z");
assert.equal(bucketStartFor(now, "daily").toISOString(), "2026-12-28T00:00:00.000Z");
const rows = aggregateRollups(
  [
    { workspaceId: "w1", projectId: null, serviceId: null, kind: "ANALYTICS", name: "pageview", payloadBytes: 10, receivedAt: now },
    { workspaceId: "w1", projectId: null, serviceId: null, kind: "ANALYTICS", name: "pageview", payloadBytes: 5, receivedAt: now, count: 3 },
    { workspaceId: "w1", projectId: null, serviceId: "s1", kind: "ERROR", name: "TypeError", payloadBytes: 7, receivedAt: now },
  ],
  "hourly",
);
assert.equal(rows.length, 2);
assert.equal(rows.find((r) => r.eventName === "pageview")?.eventCount, 4);
assert.equal(rows.find((r) => r.eventName === "pageview")?.payloadBytes, 15);
assert.equal(retentionCutoff(now, 7).toISOString(), "2026-12-21T12:34:56.000Z");

// Source guards: schema/migration/route wiring stays honest.
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
for (const model of ["model ServiceKey", "model TelemetryEvent", "model NativeIngestUsage", "model TelemetryRollup"]) {
  assert(schema.includes(model), `${model} missing from schema`);
}
assert(schema.includes("keyHash") && !schema.includes("rawKey"), "only hashed keys in schema");
const migration = readFileSync(
  new URL("../prisma/migrations/20261229000001_native_services_n0/migration.sql", import.meta.url),
  "utf8",
);
for (const table of ["service_keys", "telemetry_events", "native_ingest_usage", "telemetry_rollups"]) {
  assert(migration.includes(`"${table}"`), `${table} missing from migration`);
}
const ingest = readFileSync(new URL("../src/app/api/ingest/events/route.ts", import.meta.url), "utf8");
assert(ingest.includes('"paused"') && ingest.includes("429"), "quota pause must be explicit 429");
assert(ingest.includes("authenticateServiceKey") && ingest.includes("originAllowed"));
const store = readFileSync(new URL("../src/lib/native-services/store.ts", import.meta.url), "utf8");
assert(store.includes("acceptedCount: { lte:"), "quota increment must be atomic/conditional");
assert(store.includes("rejectedCount"), "rejections while paused must be counted");
const cron = readFileSync(new URL("../src/app/api/cron/native-services/route.ts", import.meta.url), "utf8");
assert(cron.includes("isAuthorizedCronRequest") && cron.includes("runRollups") && cron.includes("runRetention"));
const keys = readFileSync(new URL("../src/app/api/native-services/keys/route.ts", import.meta.url), "utf8");
assert(keys.includes("generateServiceKey") && keys.includes("quotaStatus"));

console.log("native services ok");
