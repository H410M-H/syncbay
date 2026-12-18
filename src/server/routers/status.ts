import { createTRPCRouter, publicProcedure } from "@/server/trpc";
import { db } from "@/lib/db";
import { checkRunnerHealth } from "@/lib/orchestrator/runner-config";

export const statusRouter = createTRPCRouter({
  get: publicProcedure.query(async () => {
    // Recent CRASHED deployments (last 24h, anonymized)
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const crashed = await db.deployment.findMany({
      where: { status: "CRASHED", completedAt: { gte: since } },
      select: { id: true, completedAt: true, healthFailures: true },
      orderBy: { completedAt: "desc" },
      take: 5,
    });

    // Uptime from probe data (last 7 days): healthy probes vs total
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const probed = await db.deployment.findMany({
      where: { lastProbeAt: { gte: weekAgo }, status: { in: ["ACTIVE", "CRASHED", "SLEEPING"] } },
      select: { healthFailures: true },
    });
    const totalProbed = probed.length;
    const failing = probed.filter((d) => (d.healthFailures ?? 0) > 0).length;
    const uptimePct = totalProbed > 0 ? Math.round(((totalProbed - failing) / totalProbed) * 1000) / 10 : 100;

    // Runner health
    let runnerOnline = false;
    try {
      const r = await checkRunnerHealth();
      runnerOnline = r.online;
    } catch {
      // runner health check failed — treat as offline
    }

    const hasIncidents = crashed.length > 0 || !runnerOnline;

    return {
      status: hasIncidents ? (crashed.length > 2 || !runnerOnline ? "outage" : "degraded") : "operational",
      runnerOnline,
      uptimePct7d: uptimePct,
      recentCrashes: crashed.map((d) => ({
        id: d.id,
        at: (d.completedAt ?? new Date()).toISOString(),
        failures: d.healthFailures ?? 0,
      })),
      checkedAt: new Date().toISOString(),
    };
  }),
});
