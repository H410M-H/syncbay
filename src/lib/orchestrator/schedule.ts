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
import { acquireOrchestratorLease, cancelSupersededQueuedDeployments, enqueueDeploymentJob } from "./job-queue";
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
  // Newest deploy wins the queue: cancel older still-queued deployments of this service.
  const superseded = await cancelSupersededQueuedDeployments(serviceId, deploymentId);
  if (superseded > 0) console.log(`[schedule] deployment ${deploymentId}: cancelled ${superseded} superseded queued deployment(s)`);
  await enqueueDeploymentJob({ deploymentId, buildId, serviceId, options: persisted as Record<string, unknown> });
  runAfterResponse(async () => {
    // Someone else (a recovery sweep) may already own it.
    if (!(await acquireOrchestratorLease(deploymentId))) return;
    await executeDeployment(deploymentId, buildId, serviceId, options);
  }, `deployment ${deploymentId}`);
}
