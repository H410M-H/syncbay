/**
 * Syncbay PaaS — Database Query Studio tRPC Router (M7)
 * Runs real queries against a managed database's connection URL and returns its real schema.
 * Read-only by default; write mode requires the OWNER or ADMIN workspace role.
 * R-11: read-only queries (SELECT/EXPLAIN/SHOW/WITH) use the postgres_ro role when available.
 */

import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "@/server/trpc";
import { TRPCError } from "@trpc/server";
import { executeQuery, getDatabaseSchema, type QueryProvider } from "@/lib/query-studio/engine";
import { maskConnectionUrl } from "@/lib/query-studio/preview";
import { maybeDecrypt } from "@/lib/crypto/env-encryption";
import { shouldUseRunnerQuery, executeQueryViaRunner, getSchemaViaRunner } from "@/lib/query-studio/runner";

const WRITE_ROLES = new Set(["OWNER", "ADMIN"]);

/** Matches queries that are safe to run via the postgres_ro read-only role. */
const READ_ONLY_QUERY_RE = /^\s*(SELECT|EXPLAIN|SHOW|WITH|VALUES|TABLE)\b/i;

function isReadOnlyQuery(query: string): boolean {
  return READ_ONLY_QUERY_RE.test(query);
}

async function loadDatabaseForUser(db: any, userId: string, databaseId: string) {
  const dbInstance = await db.databaseInstance.findFirst({
    where: {
      id: databaseId,
      environment: { project: { deletedAt: null, workspace: { members: { some: { userId } } } } },
    },
    include: {
      environment: {
        include: {
          project: { include: { workspace: { include: { members: { where: { userId }, select: { role: true } } } } } },
        },
      },
    },
  });
  if (!dbInstance) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Database not found or unauthorized" });
  }
  const role: string | undefined = dbInstance.environment?.project?.workspace?.members?.[0]?.role;
  return { dbInstance, role };
}

export const queryStudioRouter = createTRPCRouter({
  /** Execute SQL or a Redis command against a managed database */
  execute: protectedProcedure
    .input(
      z.object({
        databaseId: z.string(),
        query: z.string().min(1).max(100_000),
        safeMode: z.boolean().default(true),
        mode: z.enum(["read", "write"]).default("read"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { dbInstance, role } = await loadDatabaseForUser(ctx.db, ctx.session.user.id, input.databaseId);
      if (!role || role === "VIEWER") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Viewers cannot run queries" });
      }
      if (input.mode === "write" && !WRITE_ROLES.has(role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Write mode requires the OWNER or ADMIN role" });
      }

      try {
        // R-11: use the read-only role for SELECT/EXPLAIN/SHOW/WITH/VALUES when available.
        // Write mode always uses the main (superuser) connection URL.
        const useReadonly =
          input.mode === "read" &&
          dbInstance.provider === "POSTGRES" &&
          dbInstance.readonlyConnectionUrl &&
          isReadOnlyQuery(input.query);
        const connectionUrl = maybeDecrypt(useReadonly ? (dbInstance.readonlyConnectionUrl as string) : dbInstance.connectionUrl);

        const result = shouldUseRunnerQuery(dbInstance.provider, connectionUrl)
          ? await executeQueryViaRunner(dbInstance.id, input.query, { mode: input.mode, safeMode: input.safeMode })
          : await executeQuery(
              { provider: dbInstance.provider as QueryProvider, connectionUrl },
              input.query,
              { mode: input.mode, safeMode: input.safeMode }
            );
        return {
          ...result,
          databaseName: dbInstance.name,
          provider: dbInstance.provider,
        };
      } catch (err: any) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err.message || "Query execution failed",
        });
      }
    }),

  /** Get database tables (or Redis keys) from live introspection */
  getSchema: protectedProcedure
    .input(z.object({ databaseId: z.string() }))
    .query(async ({ ctx, input }) => {
      const { dbInstance, role } = await loadDatabaseForUser(ctx.db, ctx.session.user.id, input.databaseId);
      // Redis key names often carry session or reset tokens; viewers see table structure only.
      if (role === "VIEWER" && dbInstance.provider === "REDIS") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Viewers cannot list Redis keys; key names can contain tokens" });
      }
      try {
        const schemaUrl = maybeDecrypt(dbInstance.connectionUrl);
        const tables = shouldUseRunnerQuery(dbInstance.provider, schemaUrl)
          ? await getSchemaViaRunner(dbInstance.id)
          : await getDatabaseSchema({
              provider: dbInstance.provider as QueryProvider,
              connectionUrl: schemaUrl,
            });
        return {
          databaseName: dbInstance.name,
          provider: dbInstance.provider,
          canWrite: Boolean(role && WRITE_ROLES.has(role)),
          tables,
          // R-11: expose masked readonly URL so the client can display the read-only role.
          readonlyUrl: dbInstance.readonlyConnectionUrl ? maskConnectionUrl(maybeDecrypt(dbInstance.readonlyConnectionUrl)) : null,
        };
      } catch (err: any) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Schema introspection failed: ${err.message}` });
      }
    }),
});
