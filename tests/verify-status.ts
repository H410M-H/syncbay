import assert from "node:assert";
import {
  deploymentStatus,
  formatClockTime,
  isDeploymentInProgress,
  latestDeploymentAction,
  serviceStatus,
} from "../src/lib/status";

assert.equal(serviceStatus({ isPaused: false, deployments: [] }).label, "NOT DEPLOYED");
assert.equal(serviceStatus({ isPaused: true, deployments: [{ status: "ACTIVE" }] }).label, "SLEEPING");
assert.equal(serviceStatus({ deployments: [{ status: "DEPLOYING" }] }).label, "DEPLOYING");
assert.equal(serviceStatus({ deployments: [{ status: "FAILED" }] }).label, "FAILED");
assert.equal(serviceStatus({ deployments: [{ status: "CRASHED" }] }).badgeClass, "badge-crashed");
assert.equal(
  serviceStatus({ deployments: [{ status: "BUILDING" }, { status: "ACTIVE" }] }).label,
  "BUILDING · LIVE"
);
assert.equal(
  serviceStatus({ deployments: [{ status: "FAILED" }, { status: "ACTIVE" }] }).label,
  "FAILED · LIVE"
);
assert.equal(serviceStatus({ deployments: [{ status: "ACTIVE" }] }).label, "ACTIVE");
assert.equal(deploymentStatus("CANCELLED").label, "CANCELLED");
assert.equal(deploymentStatus("SUPERSEDED").badgeClass, "badge-secondary");
// Clock formatting: zero-padded local HH:MM:SS, safe on bad input.
assert.equal(formatClockTime(new Date(2026, 0, 2, 3, 4, 5)), "03:04:05");
assert.equal(formatClockTime(new Date(2026, 0, 2, 23, 59, 58)), "23:59:58");
assert.equal(formatClockTime(null), "--:--:--");
assert.equal(formatClockTime("not-a-date"), "--:--:--");

assert.equal(isDeploymentInProgress("BUILDING"), true);
assert.equal(isDeploymentInProgress("queued"), true);
assert.equal(isDeploymentInProgress("ACTIVE"), false);
assert.equal(isDeploymentInProgress(undefined), false);

// Latest action: newest log line wins over error and status.
const logAction = latestDeploymentAction(
  { status: "BUILDING", errorMessage: "older error", createdAt: "2026-01-01T00:00:00Z" },
  [
    { message: "Installing dependencies", timestamp: "2026-01-01T00:01:00Z" },
    { message: "  Compiling   routes  ", timestamp: "2026-01-01T00:02:00Z" },
    { message: "", timestamp: "2026-01-01T00:03:00Z" },
    { message: "no timestamp" },
  ]
);
assert.equal(logAction.source, "log");
assert.equal(logAction.label, "Compiling routes");
assert.equal(logAction.at?.toISOString(), "2026-01-01T00:02:00.000Z");

// Without logs, the recorded error wins, timed at completion.
const errorAction = latestDeploymentAction({
  status: "FAILED",
  errorMessage: "Build exited with code 1",
  createdAt: "2026-01-01T00:00:00Z",
  startedAt: "2026-01-01T00:00:10Z",
  completedAt: "2026-01-01T00:01:30Z",
});
assert.equal(errorAction.source, "error");
assert.equal(errorAction.label, "Build exited with code 1");
assert.equal(errorAction.at?.toISOString(), "2026-01-01T00:01:30.000Z");

// Otherwise the action is derived from status + timestamps.
const building = latestDeploymentAction({
  status: "BUILDING",
  createdAt: "2026-01-01T00:00:00Z",
  startedAt: "2026-01-01T00:00:10Z",
});
assert.equal(building.source, "status");
assert.equal(building.label, "Building the deployment");
assert.equal(building.at?.toISOString(), "2026-01-01T00:00:10.000Z");

const queued = latestDeploymentAction({ status: "QUEUED", createdAt: "2026-01-01T00:00:00Z" });
assert.equal(queued.label, "Queued — waiting for a runner");
assert.equal(queued.at?.toISOString(), "2026-01-01T00:00:00.000Z");

const active = latestDeploymentAction({
  status: "ACTIVE",
  createdAt: "2026-01-01T00:00:00Z",
  completedAt: "2026-01-01T00:02:00Z",
});
assert.equal(active.label, "Deployment is live");
assert.equal(active.at?.toISOString(), "2026-01-01T00:02:00.000Z");

const unknown = latestDeploymentAction({ status: "WHATEVER" });
assert.equal(unknown.label, "No activity recorded yet");
assert.equal(unknown.at, null);

// Long log lines are collapsed and truncated for list rendering.
const long = latestDeploymentAction({ status: "BUILDING" }, [
  { message: "x".repeat(300), timestamp: "2026-01-01T00:01:00Z" },
]);
assert.equal(long.label.length, 178);
assert.ok(long.label.endsWith("…"));

console.log("verify-status: ok");
