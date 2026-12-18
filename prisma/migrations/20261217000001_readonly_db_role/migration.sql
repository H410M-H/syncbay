-- R-11: add readonlyConnectionUrl to database_instances
-- Stores the connection URL for the postgres_ro read-only role provisioned alongside
-- each managed Postgres database. NULL for Redis/MySQL and older instances.
ALTER TABLE "database_instances" ADD COLUMN "readonlyConnectionUrl" TEXT;
