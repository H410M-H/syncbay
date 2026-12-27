-- F-03: API tokens expire. Existing rows keep NULL (no expiry) so live
-- integrations are not broken silently; all newly minted tokens get an expiry.
ALTER TABLE "api_tokens" ADD COLUMN "expiresAt" TIMESTAMP(3);

-- F-06: GitHub webhook delivery-id dedupe.
CREATE TABLE "github_webhook_deliveries" (
    "id" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "github_webhook_deliveries_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "github_webhook_deliveries_receivedAt_idx" ON "github_webhook_deliveries"("receivedAt");
