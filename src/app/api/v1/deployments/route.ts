import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { validateBearerToken, checkScope } from "@/lib/api/auth-token";
import { scheduleDeployment } from "@/lib/orchestrator/schedule";
import { resolveHeadCommitSha } from "@/lib/orchestrator/pr-manager";
import { logEventBus } from "@/lib/telemetry/event-bus";
import { checkRunnerPoolHealth, getRunnerConfigStatus } from "@/lib/orchestrator/runner-config";
import { admissionDecision, dispatchQueue } from "@/lib/orchestrator/runner-pool";
import { maybeFailStuckDeployments } from "@/lib/orchestrator/recovery";
import { needsRebuild, redeployFromDeployment } from "@/lib/orchestrator/service-actions";

/** Deploy preflight: a misconfigured runner is a 412 with the fix, and no deployment row is created. */
function runnerPreflight(): NextResponse | null {
  const { problem } = getRunnerConfigStatus();
  return problem ? NextResponse.json({ error: problem, code: "RUNNER_NOT_CONFIGURED" }, { status: 412 }) : null;
}

/**
 * Admission control / backpressure (opt-in RUNNER_ADMISSION=strict): when
 * every runner is offline/saturated or the dispatch queue is full, answer
 * 429 + Retry-After before creating a deployment row, instead of accepting
 * work that will hang or OOM the host. Default keeps durable queueing.
 */
async function admissionPreflight(): Promise<NextResponse | null> {
  if ((process.env.RUNNER_ADMISSION || "").trim().toLowerCase() !== "strict") return null;
  const ranked = await checkRunnerPoolHealth().catch(() => []);
  if (!ranked.length) return null;
  const decision = admissionDecision({
    eligibleRunners: ranked.filter((r) => r.eligible).length,
    totalRunners: ranked.length,
    queueWaiting: dispatchQueue.waiting,
    queueMax: Number(process.env.RUNNER_DISPATCH_QUEUE_MAX) || 32,
  });
  if (decision.action !== "reject") return null;
  return NextResponse.json(
    { error: `Runner capacity unavailable: ${decision.reason}`, code: "RUNNER_SATURATED", retryAfterSecs: decision.retryAfterSecs },
    { status: 429, headers: { "Retry-After": String(decision.retryAfterSecs) } }
  );
}

export const dynamic = "force-dynamic";
// Deployments run in after(); give them the full serverless budget.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  try {
    const auth = await validateBearerToken(req.headers.get("authorization"));
    const { searchParams } = new URL(req.url);
    const serviceId = searchParams.get("serviceId");

    if (!serviceId) {
      return NextResponse.json({ error: "Missing query parameter 'serviceId'" }, { status: 400 });
    }

    await maybeFailStuckDeployments();
    const service = await db.service.findFirst({
      where: {
        id: serviceId,
        environment: { project: { workspaceId: auth.workspaceId } },
      },
      include: {
        deployments: {
          take: 20,
          orderBy: { createdAt: "desc" },
          include: { build: true },
        },
      },
    });

    if (!service) {
      return NextResponse.json({ error: "Service not found" }, { status: 404 });
    }

    return NextResponse.json({
      serviceId: service.id,
      deployments: service.deployments.map((d) => ({
        id: d.id,
        status: d.status,
        commitSha: d.build?.commitSha || null,
        commitMessage: d.build?.commitMessage || null,
        createdAt: d.createdAt,
        completedAt: d.completedAt,
        buildDurationMs: d.buildDurationMs,
        errorMessage: d.errorMessage || logEventBus.getError(d.id) || null,
      })),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: err.message.includes("token") ? 401 : 400 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await validateBearerToken(req.headers.get("authorization"));
    if (!checkScope(auth.scope, "DEPLOY_ONLY") && !checkScope(auth.scope, "FULL_ACCESS")) {
      return NextResponse.json({ error: "Token scope insufficient: Requires DEPLOY_ONLY or FULL_ACCESS" }, { status: 403 });
    }

    const body = await req.json();

    // Redeployment Branch: redeploy an existing deployment by deploymentId
    if (body.deploymentId && (body.redeploy || !body.serviceId)) {
      const prev = await db.deployment.findFirst({
        where: {
          id: body.deploymentId,
          service: {
            environment: { project: { workspaceId: auth.workspaceId } },
          },
        },
        include: { build: true, service: { include: { environment: true } } },
      });

      if (!prev) {
        return NextResponse.json({ error: "Previous deployment not found in workspace" }, { status: 404 });
      }

      const blocked = runnerPreflight() ?? (await admissionPreflight());
      if (blocked) return blocked;

      const shouldRebuild = Boolean(body.rebuild ?? needsRebuild(prev));
      const { deployment, buildId: targetBuildId } = await redeployFromDeployment(db, prev, {
        rebuild: shouldRebuild,
        cleanBuild: Boolean(body.rebuild),
        userId: auth.userId || undefined,
        triggeredBy: auth.userId || `token:${auth.tokenName}`,
      });

      return NextResponse.json(
        {
          deploymentId: deployment.id,
          buildId: targetBuildId,
          status: "QUEUED",
          rebuild: shouldRebuild,
          serviceName: prev.service.name,
          logsUrl: `/api/deployments/${deployment.id}/logs/stream`,
          message: body.rebuild
            ? "Clean rebuild queued successfully on Syncbay edge pipeline"
            : "Fast redeploy queued successfully on Syncbay edge pipeline",
        },
        { status: 202 }
      );
    }

    if (!body.serviceId) {
      return NextResponse.json({ error: "Field 'serviceId' or 'deploymentId' is required" }, { status: 400 });
    }

    const service = await db.service.findFirst({
      where: {
        id: body.serviceId,
        environment: { project: { workspaceId: auth.workspaceId } },
      },
      include: { environment: true },
    });

    if (!service) {
      return NextResponse.json({ error: "Service not found in workspace" }, { status: 404 });
    }
    const blocked = runnerPreflight() ?? (await admissionPreflight());
    if (blocked) return blocked;

    // Real HEAD of the tracked branch, or null — never an invented SHA
    const commitSha =
      body.commitSha ||
      (await resolveHeadCommitSha(service.repoUrl, service.branch, {
        projectId: service.environment.projectId,
        userId: auth.userId || undefined,
      }));
    const commitMessage = body.commitMessage || "CLI trigger deployment";

    const build = await db.build.create({
      data: {
        serviceId: service.id,
        commitSha,
        commitMessage,
        triggeredBy: auth.userId || `token:${auth.tokenName}`,
        status: "QUEUED",
      },
    });

    const deployment = await db.deployment.create({
      data: {
        serviceId: service.id,
        buildId: build.id,
        triggeredBy: auth.userId || `token:${auth.tokenName}`,
        status: "QUEUED",
      },
    });

    await scheduleDeployment(deployment.id, build.id, service.id, {
      serviceId: service.id,
      commitSha: commitSha || undefined,
      commitMessage,
      cleanBuild: Boolean(body.cleanBuild ?? body.rebuild),
      userId: auth.userId || undefined,
    });

    return NextResponse.json(
      {
        deploymentId: deployment.id,
        buildId: build.id,
        status: "QUEUED",
        serviceName: service.name,
        logsUrl: `/api/deployments/${deployment.id}/logs/stream`,
        message: "Deployment queued successfully on Syncbay edge pipeline",
      },
      { status: 202 }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: err.message.includes("token") ? 401 : 400 });
  }
}
