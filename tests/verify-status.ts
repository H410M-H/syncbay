import assert from "node:assert";
import { deploymentStatus, serviceStatus } from "../src/lib/status";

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
console.log("verify-status: ok");
