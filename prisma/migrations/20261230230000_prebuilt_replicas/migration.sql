-- Prebuilt replica execution: extra replica host ports per deployment (services.replicas already exists).
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "replicaPorts" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
