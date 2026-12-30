-- Prebuilt replicas: desired count per service + extra replica host ports per deployment.
ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "replicas" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "replicaPorts" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
