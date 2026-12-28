-- Newsletter subscribers for product update emails (footer + changelog
-- signup forms). Non-destructive: one new table. The unsubscribe token is
-- stored only as a SHA-256 hash.

CREATE TABLE IF NOT EXISTS "newsletter_subscribers" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SUBSCRIBED',
    "source" TEXT,
    "unsubscribeTokenHash" TEXT NOT NULL,
    "subscribedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unsubscribedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "newsletter_subscribers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "newsletter_subscribers_email_key"
    ON "newsletter_subscribers"("email");

CREATE UNIQUE INDEX IF NOT EXISTS "newsletter_subscribers_unsubscribeTokenHash_key"
    ON "newsletter_subscribers"("unsubscribeTokenHash");

CREATE INDEX IF NOT EXISTS "newsletter_subscribers_status_createdAt_idx"
    ON "newsletter_subscribers"("status", "createdAt");
