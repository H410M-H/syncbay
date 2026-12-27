-- Polar plan subscriptions (PR1: schema + catalogue groundwork).
-- Non-destructive: new nullable columns/tables, backfills, and relaxing
-- NOT NULL on credit_transactions columns that only top-ups populate.

ALTER TABLE "workspaces"
  ADD COLUMN IF NOT EXISTS "polarSubscriptionId" TEXT,
  ADD COLUMN IF NOT EXISTS "subscriptionInterval" TEXT,
  ADD COLUMN IF NOT EXISTS "subscriptionCancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "pastDueSince" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "graceEndsAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "pastDueLastNotifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "manualPlanKey" TEXT,
  ADD COLUMN IF NOT EXISTS "manualPlanExpiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "workspaces_polarSubscriptionId_key"
  ON "workspaces"("polarSubscriptionId");

-- creditBalanceCents is canonical; sync the legacy creditBalance mirror once.
UPDATE "workspaces"
SET "creditBalance" = "creditBalanceCents"
WHERE "creditBalance" <> "creditBalanceCents";

ALTER TABLE "credit_transactions"
  ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'TOPUP',
  ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT,
  ADD COLUMN IF NOT EXISTS "polarSubscriptionId" TEXT,
  ADD COLUMN IF NOT EXISTS "planKey" TEXT,
  ADD COLUMN IF NOT EXISTS "billingInterval" TEXT,
  ADD COLUMN IF NOT EXISTS "periodEnd" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "refundedCredits" INTEGER NOT NULL DEFAULT 0;

-- Backfill: legacy Stripe plan grants encoded the plan in packKey
-- ('plan_<key>') and a synthetic key in polarOrderId. Classify them, move
-- the synthetic key to idempotencyKey, and clear the Polar-only columns.
UPDATE "credit_transactions"
SET "kind" = 'PLAN_INCLUDED',
    "planKey" = substring("packKey" FROM 6),
    "billingInterval" = 'monthly'
WHERE "packKey" LIKE 'plan\_%';

UPDATE "credit_transactions"
SET "idempotencyKey" = "polarOrderId"
WHERE "idempotencyKey" IS NULL AND "polarOrderId" IS NOT NULL;

UPDATE "credit_transactions"
SET "idempotencyKey" = 'polar-order:' || "polarOrderId"
WHERE "kind" = 'TOPUP' AND "polarOrderId" IS NOT NULL
  AND "idempotencyKey" = "polarOrderId";

UPDATE "credit_transactions"
SET "polarOrderId" = NULL, "packKey" = NULL
WHERE "kind" = 'PLAN_INCLUDED';

-- Plan grants and refund audit rows have no Polar order/pack.
ALTER TABLE "credit_transactions" ALTER COLUMN "polarOrderId" DROP NOT NULL;
ALTER TABLE "credit_transactions" ALTER COLUMN "packKey" DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "credit_transactions_idempotencyKey_key"
  ON "credit_transactions"("idempotencyKey");

CREATE INDEX IF NOT EXISTS "credit_transactions_polarSubscriptionId_idx"
  ON "credit_transactions"("polarSubscriptionId");

CREATE TABLE IF NOT EXISTS "polar_webhook_events" (
  "id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PROCESSING',
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  CONSTRAINT "polar_webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "polar_webhook_events_type_idx"
  ON "polar_webhook_events"("type");

CREATE INDEX IF NOT EXISTS "polar_webhook_events_status_receivedAt_idx"
  ON "polar_webhook_events"("status", "receivedAt");
