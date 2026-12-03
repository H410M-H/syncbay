-- Polar.sh Prepaid Compute Credit Billing (non-destructive)

ALTER TABLE "workspaces"
  ADD COLUMN IF NOT EXISTS "creditBalance" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "polarCustomerId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "workspaces_polarCustomerId_key"
  ON "workspaces"("polarCustomerId");

CREATE TABLE IF NOT EXISTS "credit_transactions" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "userId" TEXT,
  "polarOrderId" TEXT NOT NULL,
  "polarCheckoutId" TEXT,
  "packKey" TEXT NOT NULL,
  "amountCents" INTEGER NOT NULL,
  "creditsAdded" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'COMPLETED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "credit_transactions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "credit_transactions_polarOrderId_key"
  ON "credit_transactions"("polarOrderId");

CREATE INDEX IF NOT EXISTS "credit_transactions_workspaceId_createdAt_idx"
  ON "credit_transactions"("workspaceId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "credit_transactions_userId_idx"
  ON "credit_transactions"("userId");

ALTER TABLE "credit_transactions"
  ADD CONSTRAINT "credit_transactions_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "credit_transactions"
  ADD CONSTRAINT "credit_transactions_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
