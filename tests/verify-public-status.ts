import assert from "node:assert";
import { buildPublicStatus, EXTERNAL_STATUS_URL, type StatusSignals } from "../src/lib/public-status-core";

const base: StatusSignals = {
  dbOk: true,
  runnerStatus: "online",
  tunnelStatus: "RUNNING",
  appProbeAgeMinutes: 1,
  failingApps: "none",
  managedDbRecordedFailure: false,
};
const now = new Date("2026-12-26T15:00:00Z");
const byId = (s: ReturnType<typeof buildPublicStatus>, id: string) =>
  s.components.find((c) => c.id === id)!;

// All monitored signals healthy -> operational, unmonitored rows stay honest.
let status = buildPublicStatus(base, now);
assert.equal(status.overall, "operational");
assert.equal(byId(status, "managed-databases").state, "not_monitored");
assert.equal(byId(status, "scheduled-jobs").state, "not_monitored");
assert.equal(byId(status, "cloudflare-edge").state, "not_monitored");
// Interim external status page is exposed honestly, as a link only.
assert.equal(EXTERNAL_STATUS_URL, "https://syncbay.instatus.com");
assert.equal(status.externalStatusUrl, EXTERNAL_STATUS_URL);

// No probe data is unknown, never a fabricated perfect score.
status = buildPublicStatus({ ...base, appProbeAgeMinutes: null, failingApps: null }, now);
assert.equal(byId(status, "app-health").state, "unknown");
assert.equal(status.overall, "partial");

// Stale probes are unknown.
status = buildPublicStatus({ ...base, appProbeAgeMinutes: 30 }, now);
assert.equal(byId(status, "app-health").state, "unknown");

// One failing customer app degrades app-health, never a platform outage.
status = buildPublicStatus({ ...base, failingApps: "some" }, now);
assert.equal(byId(status, "app-health").state, "degraded");
assert.equal(status.overall, "degraded");

// Runner not configured is unknown, not a permanent outage.
status = buildPublicStatus({ ...base, runnerStatus: "not_configured", tunnelStatus: null }, now);
assert.equal(byId(status, "runner").state, "unknown");
assert.notEqual(status.overall, "outage");

// Runner offline is an outage; tunnel reconnecting is degraded.
status = buildPublicStatus({ ...base, runnerStatus: "offline" }, now);
assert.equal(status.overall, "outage");
status = buildPublicStatus({ ...base, tunnelStatus: "RECONNECTING" }, now);
assert.equal(byId(status, "ingress").state, "degraded");

// DB ping failure: control-db outage, dashboard degraded.
status = buildPublicStatus({ ...base, dbOk: false }, now);
assert.equal(byId(status, "control-db").state, "outage");
assert.equal(byId(status, "control-plane").state, "degraded");

// Recorded managed-DB failure surfaces as degraded; silence never shows green.
status = buildPublicStatus({ ...base, managedDbRecordedFailure: true }, now);
assert.equal(byId(status, "managed-databases").state, "degraded");
assert.equal(status.overall, "degraded");

// Payload carries no ids, hostnames, versions or uptime claims.
const serialized = JSON.stringify(buildPublicStatus(base, now));
assert.ok(!/uptime/i.test(serialized), "no uptime claim");
assert.ok(!/cuid|hostname|version/i.test(serialized), "no internals leaked");

console.log("verify-public-status: ok");
