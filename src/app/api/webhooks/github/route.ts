import { NextResponse } from "next/server";
import crypto from "crypto";
import { db } from "@/lib/db";
import { scheduleDeployment } from "@/lib/orchestrator/schedule";
import { handlePullRequestWebhook } from "@/lib/orchestrator/pr-manager";

// Deployments run in after(); give them the full serverless budget.
export const maxDuration = 300;

export async function POST(req: Request) {
  // Read per-request: a module-level capture goes stale across env changes
  // and made a missing secret indistinguishable from a bad signature.
  const WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET;
  if (!WEBHOOK_SECRET) {
    console.error("[github-webhook] GITHUB_WEBHOOK_SECRET is not set; rejecting delivery");
    return NextResponse.json({ error: "Server misconfiguration" }, { status: 500 });
  }

  const signature = req.headers.get("x-hub-signature-256");
  const eventName = req.headers.get("x-github-event");
  const id = req.headers.get("x-github-delivery");

  if (!signature || !eventName || !id) {
    return NextResponse.json({ error: "Missing GitHub headers" }, { status: 400 });
  }

  const payloadText = await req.text();

  // Verify HMAC signature
  const hmac = crypto.createHmac("sha256", WEBHOOK_SECRET);
  const digest = Buffer.from("sha256=" + hmac.update(payloadText).digest("hex"));
  const provided = Buffer.from(signature);

  if (provided.length !== digest.length || !crypto.timingSafeEqual(provided, digest)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload;
  try {
    payload = JSON.parse(payloadText);
  } catch (e) {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Handle push event
  if (eventName === "push") {
    const commitSha = payload.after;
    if (payload.deleted || !commitSha || commitSha === "0000000000000000000000000000000000000000") {
      return NextResponse.json({ message: "Branch deleted, skipping push event." }, { status: 200 });
    }

    const rawRepoUrl = payload.repository?.html_url || payload.repository?.clone_url || "";
    const fullName = payload.repository?.full_name || ""; // e.g. "H410M-H/portfolio"
    const normalizedRepoUrl = rawRepoUrl.replace(/\/$/, "").replace(/\.git$/, "");
    const branchRef = payload.ref || ""; // e.g. refs/heads/master
    const branch = branchRef.replace(/^refs\/heads\//, "");
    const commitMessage = payload.head_commit?.message?.split("\n")[0] || "Update from GitHub push";

    // Find services linked to this repository and branch (case-insensitive & URL flexible)
    const urlConditions: any[] = [
      { repoUrl: { equals: normalizedRepoUrl, mode: "insensitive" } },
      { repoUrl: { equals: `${normalizedRepoUrl}.git`, mode: "insensitive" } },
      { repoUrl: { equals: `${normalizedRepoUrl}/`, mode: "insensitive" } },
      { repoUrl: { equals: rawRepoUrl, mode: "insensitive" } },
    ];
    if (fullName) {
      urlConditions.push({ repoUrl: { contains: fullName, mode: "insensitive" } });
    }

    const branchConditions: any[] = [
      { branch },
      { branch: null },
      { branch: "" },
    ];
    if (branch === "main") branchConditions.push({ branch: "master" });
    if (branch === "master") branchConditions.push({ branch: "main" });

    const services = await db.service.findMany({
      where: {
        OR: urlConditions,
        AND: [
          { OR: branchConditions },
          { isPaused: false },
          { deletedAt: null },
          { autoDeployOnPush: true },
        ],
      },
    });

    if (services.length === 0) {
      console.warn(`[github-webhook] push ${commitSha.slice(0, 7)} matched no auto-deploy service (repo=${fullName || normalizedRepoUrl} branch=${branch})`);
      return NextResponse.json({
        message: `No push-auto-deploy services linked to repository "${fullName || normalizedRepoUrl}" on branch "${branch}". Services configured for GitHub Actions deployment are intentionally skipped here.`,
      }, { status: 200 });
    }

    // For each matching service, automatically trigger deployment
    const results = [];
    for (const service of services) {
      // Create Build record
      const build = await db.build.create({
        data: {
          serviceId: service.id,
          commitSha: commitSha,
          commitMessage: commitMessage,
          triggeredBy: "github-webhook",
          status: "QUEUED",
        },
      });

      // Create Deployment record
      const deployment = await db.deployment.create({
        data: {
          serviceId: service.id,
          buildId: build.id,
          triggeredBy: "github-webhook",
          status: "QUEUED",
        },
      });

      // Durable job row now; the build runs after the response (recovered by the cron if it dies)
      await scheduleDeployment(deployment.id, build.id, service.id, {
        serviceId: service.id,
        commitSha,
        commitMessage,
      });

      results.push({ serviceId: service.id, buildId: build.id, deploymentId: deployment.id });
    }

    return NextResponse.json({
      message: `Push received for ${commitSha.slice(0, 7)}. Automated deployment started for ${results.length} service(s).`,
      data: results,
    }, { status: 202 });
  }

  // Handle pull_request event for ephemeral preview environments (F20)
  if (eventName === "pull_request") {
    const result = await handlePullRequestWebhook(payload);
    return NextResponse.json({ message: "Pull request processed", data: result }, { status: 200 });
  }

  if (eventName === "ping") {
    return NextResponse.json({ message: "pong" }, { status: 200 });
  }

  return NextResponse.json({ message: `Ignored event: ${eventName}` }, { status: 200 });
}
