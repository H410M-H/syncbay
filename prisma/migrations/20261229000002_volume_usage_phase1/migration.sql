-- A9 Phase 1: measured volume usage, additive only.
ALTER TABLE "volumes" ADD COLUMN "usedBytes" BIGINT;
ALTER TABLE "volumes" ADD COLUMN "usageMeasuredAt" TIMESTAMP(3);
ALTER TABLE "volumes" ADD COLUMN "enforcementState" TEXT NOT NULL DEFAULT 'UNKNOWN';
