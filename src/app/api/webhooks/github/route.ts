import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { scheduleDeployment } from "@/lib/orchestrator/schedule";
import { handlePullRequestWebhook } from "@/lib/orchestrator/pr-manager";
import { verifyGithubSignature } from "@/lib/github-webhook-sync";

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

  if (!verifyGithubSignature(payloadText, signature, WEBHOOK_SECRET)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload;
  try {
    payload = JSON.parse(payloadText);
  } catch (e) {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Delivery-id dedupe (F-06): claim this delivery before doing any work.
  // GitHub redeliveries (same x-github-delivery) are acknowledged without
  // creating duplicate builds/deploys. A failed claim that is not a
  // duplicate surfaces as an error so GitHub retries rather than us
  // silently dropping a real delivery.
  try {
    await db.githubWebhookDelivery.create({ data: { id, event: eventName } });
  } catch (err: any) {
    if (err?.code === "P2002") {
      return NextResponse.json({ message: "Duplicate delivery ignored", delivery: id }, { status: 200 });
    }
    console.error("[github-webhook] delivery dedupe claim failed", err);
    return NextResponse.json({ error: "Failed to record delivery" }, { status: 500 });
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

    // Exact repository identity only (F-06): a substring/"contains" match
    // let a push to a/b trigger services whose repoUrl merely contained
    // that string. Enumerate the canonical URL spellings of this exact
    // owner/repo and match them exactly (case-insensitively).
    const exactRepoUrls = new Set<string>([
      normalizedRepoUrl,
      `${normalizedRepoUrl}.git`,
      `${normalizedRepoUrl}/`,
      rawRepoUrl,
    ]);
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName)) {
      for (const base of [
        `https://github.com/${fullName}`,
        `http://github.com/${fullName}`,
        `git@github.com:${fullName}`,
        `ssh://git@github.com/${fullName}`,
        `github.com/${fullName}`,
      ]) {
        exactRepoUrls.add(base);
        exactRepoUrls.add(`${base}.git`);
        exactRepoUrls.add(`${base}/`);
      }
    }
    const urlConditions: any[] = [...exactRepoUrls]
      .filter(Boolean)
      .map((repoUrl) => ({ repoUrl: { equals: repoUrl, mode: "insensitive" } }));

    // Exact branch only: main and master are different branches; a push to
    // one must not deploy a service configured for the other.
    const branchConditions: any[] = [{ branch }];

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
