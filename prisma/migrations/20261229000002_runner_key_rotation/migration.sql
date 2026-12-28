-- Staged runner HMAC key rotation records (fingerprint only, never the secret).
CREATE TABLE "runner_key_rotations" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'STAGED',
    "createdById" TEXT NOT NULL,
    "verifiedSlot" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3),
    "activatedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "runner_key_rotations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "runner_key_rotations_status_createdAt_idx" ON "runner_key_rotations"("status", "createdAt");
