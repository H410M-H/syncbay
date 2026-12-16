-- Add builder and detectedStack to builds for deployment detail view
ALTER TABLE "builds" ADD COLUMN IF NOT EXISTS "builder" TEXT;
ALTER TABLE "builds" ADD COLUMN IF NOT EXISTS "detectedStack" TEXT;
