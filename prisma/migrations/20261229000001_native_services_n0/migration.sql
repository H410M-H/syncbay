-- Native services N0 foundation (Phase B): tenant ServiceKeys, unified
-- telemetry event store, monthly ingest quota counters, hourly/daily
-- rollups. Non-destructive: new enums/tables only. Tenant ids are scalar
-- columns (same pattern as traffic_samples/metric_samples); FKs below keep
-- workspace/key deletion from orphaning tenant data.

DO $$ BEGIN
  CREATE TYPE "ServiceKeyKind" AS ENUM ('PUBLIC', 'SECRET', 'DSN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "TelemetryEventKind" AS ENUM ('ANALYTICS', 'ERROR', 'LOG', 'CUSTOM');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "service_keys" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT,
    "serviceId" TEXT,
    "name" TEXT NOT NULL,
    "kind" "ServiceKeyKind" NOT NULL DEFAULT 'SECRET',
    "keyPrefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "allowedOrigins" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "environment" TEXT NOT NULL DEFAULT 'production',
    "monthlyQuota" INTEGER,
    "createdById" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "service_keys_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "service_keys_keyHash_key" ON "service_keys"("keyHash");
CREATE INDEX IF NOT EXISTS "service_keys_workspaceId_createdAt_idx" ON "service_keys"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "service_keys_serviceId_idx" ON "service_keys"("serviceId");

CREATE TABLE IF NOT EXISTS "telemetry_events" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT,
    "serviceId" TEXT,
    "serviceKeyId" TEXT NOT NULL,
    "kind" "TelemetryEventKind" NOT NULL,
    "name" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'production',
    "payload" JSONB NOT NULL DEFAULT '{}',
    "payloadBytes" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "telemetry_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "telemetry_events_serviceKeyId_idempotencyKey_key"
    ON "telemetry_events"("serviceKeyId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "telemetry_events_workspaceId_receivedAt_idx"
    ON "telemetry_events"("workspaceId", "receivedAt");
CREATE INDEX IF NOT EXISTS "telemetry_events_workspaceId_kind_receivedAt_idx"
    ON "telemetry_events"("workspaceId", "kind", "receivedAt");
CREATE INDEX IF NOT EXISTS "telemetry_events_serviceId_receivedAt_idx"
    ON "telemetry_events"("serviceId", "receivedAt");
CREATE INDEX IF NOT EXISTS "telemetry_events_receivedAt_idx" ON "telemetry_events"("receivedAt");

CREATE TABLE IF NOT EXISTS "native_ingest_usage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "acceptedCount" INTEGER NOT NULL DEFAULT 0,
    "acceptedBytes" BIGINT NOT NULL DEFAULT 0,
    "rejectedCount" INTEGER NOT NULL DEFAULT 0,
    "rejectedBytes" BIGINT NOT NULL DEFAULT 0,
    "pausedAt" TIMESTAMP(3),
    "lastRejectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "native_ingest_usage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "native_ingest_usage_workspaceId_periodKey_kind_key"
    ON "native_ingest_usage"("workspaceId", "periodKey", "kind");
CREATE INDEX IF NOT EXISTS "native_ingest_usage_workspaceId_periodKey_idx"
    ON "native_ingest_usage"("workspaceId", "periodKey");

CREATE TABLE IF NOT EXISTS "telemetry_rollups" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL DEFAULT '',
    "serviceId" TEXT NOT NULL DEFAULT '',
    "kind" "TelemetryEventKind" NOT NULL,
    "granularity" TEXT NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "eventName" TEXT NOT NULL,
    "eventCount" INTEGER NOT NULL DEFAULT 0,
    "payloadBytes" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "telemetry_rollups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "telemetry_rollups_workspaceId_projectId_serviceId_granularity_bucketStart_kind_eventName_key"
    ON "telemetry_rollups"("workspaceId", "projectId", "serviceId", "granularity", "bucketStart", "kind", "eventName");
CREATE INDEX IF NOT EXISTS "telemetry_rollups_workspaceId_granularity_bucketStart_idx"
    ON "telemetry_rollups"("workspaceId", "granularity", "bucketStart");
CREATE INDEX IF NOT EXISTS "telemetry_rollups_granularity_bucketStart_idx"
    ON "telemetry_rollups"("granularity", "bucketStart");

-- Tenant cleanup: deleting a workspace or key removes its native-services
-- data instead of orphaning it until the retention sweep.
DO $$ BEGIN
  ALTER TABLE "service_keys"
    ADD CONSTRAINT "service_keys_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "telemetry_events"
    ADD CONSTRAINT "telemetry_events_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "telemetry_events"
    ADD CONSTRAINT "telemetry_events_serviceKeyId_fkey"
    FOREIGN KEY ("serviceKeyId") REFERENCES "service_keys"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "native_ingest_usage"
    ADD CONSTRAINT "native_ingest_usage_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "telemetry_rollups"
    ADD CONSTRAINT "telemetry_rollups_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
