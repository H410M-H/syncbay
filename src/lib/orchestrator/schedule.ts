/**
 * Durable deployment scheduling (Team A).
 *
 * Request handlers call `scheduleDeployment()` instead of firing `executeDeployment()` and
 * forgetting it. The `DeploymentJob` row is written before the response, and the work runs in
 * Next's `after()`, which keeps the serverless function alive for the route's `maxDuration`
 * (300 s on every route that deploys). If the function still dies, or the build outlives the
 * engine's poll budget, the orchestrator lease lapses and `recoverStaleDeployments()` picks the
 * deployment up from the cron.
 */

import { after } from "next/server";
import { executeDeployment, type TriggerOptions } from "./engine";
import { acquireOrchestratorLease, cancelSupersededDeployments, enqueueDeploymentJob } from "./job-queue";
import { getRunnerDriver } from "./runner-driver";
import { recoverStaleDeployments } from "./recovery";
import { getRunnerConfigStatus } from "./runner-config";

/**
 * Runs `task` after the response is sent. Outside a request scope (scripts, tests, the
 * runner) `after()` throws, so the task just runs in the background.
 */
export function runAfterResponse(task: () => Promise<unknown>, label: string): void {
  const run = () =>
    task().catch((err) => {
      console.error(`[schedule] ${label} failed:`, err?.message || err);
    });
  try {
    after(run);
  } catch {
    void run();
  }
}

export async function scheduleDeployment(
  deploymentId: string,
  buildId: string,
  serviceId: string,
  options: TriggerOptions = { serviceId }
): Promise<void> {
  // User-facing routes preflight the runner config (assertRunnerConfigured) before creating the
  // deployment. Webhooks and crons still schedule; the engine then fails the deployment with the
  // same actionable message, which is also logged here.
  const { problem, warnings } = getRunnerConfigStatus();
  if (problem) console.warn(`[schedule] deployment ${deploymentId}: ${problem}`);
  for (const warning of warnings) console.warn(`[schedule] deployment ${deploymentId}: ${warning}`);
  const { serviceId: _sid, ...persisted } = options;
  // Newest deploy wins: supersede older in-flight deployments of this service
  // (queued AND building) and stop their runner builds so the single build slot
  // frees immediately instead of finishing a stale commit first.
  const superseded = await cancelSupersededDeployments(serviceId, deploymentId);
  if (superseded.length > 0) {
    console.log(`[schedule] deployment ${deploymentId}: superseded ${superseded.length} older in-flight deployment(s)`);
    await Promise.allSettled(
      superseded
        .filter((d) => d.runnerJobId)
        .map(async (d) => {
          const driver = getRunnerDriver((d.driverType as TriggerOptions["driverType"]) ?? undefined);
          await driver.stopContainer(d.runnerJobId!);
        })
    );
  }
  await enqueueDeploymentJob({ deploymentId, buildId, serviceId, options: persisted as Record<string, unknown> });
  runAfterResponse(async () => {
    // Someone else (a recovery sweep) may already own it.
    if (!(await acquireOrchestratorLease(deploymentId))) return;
    await executeDeployment(deploymentId, buildId, serviceId, options);
  }, `deployment ${deploymentId}`);
}

// ─── Opportunistic full recovery (dashboard reads) ────────────────────────────
// The external per-minute cron is the primary recovery driver, but a control plane
// whose cron caller is missing/broken must still heal: dashboard deployment reads
// trigger the same sweep (throttled, coalesced, after the response) so a handed-off
// deployment resumes polling instead of sitting DEPLOYING until someone redeploys.
const recoveryTriggerState = { lastRunAt: 0, inFlight: false };

export function maybeTriggerRecovery(throttleMs = 60_000): void {
  const now = Date.now();
  if (recoveryTriggerState.inFlight || now - recoveryTriggerState.lastRunAt < throttleMs) return;
  recoveryTriggerState.lastRunAt = now;
  recoveryTriggerState.inFlight = true;
  runAfterResponse(async () => {
    try {
      const report = await recoverStaleDeployments({ pollBudgetMs: 200_000 });
      if (report.resumed.length || report.rerun.length || report.failed.length || report.superseded.length) {
        console.log(
          `[recovery] opportunistic sweep: resumed=${report.resumed.length} rerun=${report.rerun.length} failed=${report.failed.length} superseded=${report.superseded.length}`
        );
      }
    } finally {
      recoveryTriggerState.inFlight = false;
    }
  }, "opportunistic recovery sweep");
}
