-- Multi-runner load balancing: deployment->runner affinity + node registry.
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "runnerId" TEXT;
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "runnerUrl" TEXT;

CREATE TABLE IF NOT EXISTS "runner_nodes" (
    "id" TEXT NOT NULL,
    "url" TEXT,
    "version" TEXT,
    "load1" DOUBLE PRECISION,
    "ramFreeMb" INTEGER,
    "activeJobs" INTEGER NOT NULL DEFAULT 0,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "runner_nodes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "runner_nodes_lastSeenAt_idx" ON "runner_nodes"("lastSeenAt");
