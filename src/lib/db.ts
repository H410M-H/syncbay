import { PrismaClient } from "@prisma/client";

let _prisma: PrismaClient | undefined;

/**
 * Cap each serverless instance to a single Postgres connection unless the
 * operator already set `connection_limit`. Prisma's default pool
 * (num_cpus * 2 + 1) per function instance exhausts a small RDS instance's
 * connection slots under Vercel concurrency — observed 2026-12-30 as
 * `FATAL: remaining connection slots are reserved for roles with privileges
 * of the "rds_reserved" role`, which also blocked production builds at
 * `prisma migrate deploy`. One connection per instance plus a bounded pool
 * wait is the standard serverless posture; a real pooler (RDS Proxy /
 * PgBouncer) remains the long-term fix.
 */
export function withConnectionLimit(url: string | undefined): string | undefined {
  if (!url) return url;
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has("connection_limit")) {
      parsed.searchParams.set("connection_limit", "1");
    }
    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set("pool_timeout", "20");
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

function getPrisma(): PrismaClient {
  if (!_prisma) {
    const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
    const url = withConnectionLimit(process.env.DATABASE_URL);
    _prisma =
      globalForPrisma.prisma ??
      new PrismaClient({
        ...(url ? { datasources: { db: { url } } } : {}),
        log:
          process.env.NODE_ENV === "development"
            ? ["query", "error", "warn"]
            : ["error"],
      });
    if (process.env.NODE_ENV !== "production") {
      globalForPrisma.prisma = _prisma;
    }
  }
  return _prisma;
}

export const db = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = getPrisma();
    const val = (client as any)[prop];
    return typeof val === "function" ? val.bind(client) : val;
  },
});
