CREATE TYPE "DatabaseBackupStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

CREATE TABLE "database_backups" (
    "id" TEXT NOT NULL,
    "databaseId" TEXT NOT NULL,
    "r2Key" TEXT NOT NULL,
    "sizeBytes" BIGINT,
    "status" "DatabaseBackupStatus" NOT NULL DEFAULT 'PENDING',
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "database_backups_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "database_backups_databaseId_startedAt_idx" ON "database_backups"("databaseId", "startedAt");

ALTER TABLE "database_backups" ADD CONSTRAINT "database_backups_databaseId_fkey"
    FOREIGN KEY ("databaseId") REFERENCES "database_instances"("id") ON DELETE CASCADE ON UPDATE CASCADE;
