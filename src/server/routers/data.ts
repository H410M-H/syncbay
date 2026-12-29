/**
 * Syncbay — Data view inventory (project → environments → databases, services → volumes; buckets).
 * Explicit `select`s only: no variables, no raw connection URLs, no passwords leave the server.
 * Database URLs are returned masked (`maskConnectionUrl`).
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, protectedProcedure } from "@/server/trpc";
import { maskConnectionUrl } from "@/lib/query-studio/preview";
import { maybeDecrypt } from "@/lib/crypto/env-encryption";
import { getRunnerBaseUrl } from "@/lib/runner-client";
import { readStorageConfig, storageProvider } from "@/lib/storage-provider";
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import {
  createRestoreIngressUpload,
  deleteRestoreIngressObject,
  isExactBackupKey,
  isRestoreIngressKey,
  restoreDatabase,
  validateRestoreIngressObject,
} from "@/lib/database/restore";

function getBackupR2Client(): { client: S3Client; bucket: string } | null {
  const bucket = process.env.R2_BACKUP_BUCKET;
  const endpoint = process.env.R2_ENDPOINT;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) return null;
  return {
    client: new S3Client({ endpoint, region: "auto", credentials: { accessKeyId, secretAccessKey } }),
    bucket,
  };
}

function isBackupsConfigured(): boolean {
  return Boolean(
    process.env.R2_BACKUP_BUCKET &&
      process.env.R2_ENDPOINT &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY
  );
}

/**
 * Resolves a service's active Postgres database for OWNER/ADMIN-only data
 * operations (restore + restore ingress). Returns null for non-members,
 * MEMBER/VIEWER, and missing services alike — no existence leak.
 */
async function resolveOwnerAdminDatabase(ctx: any, userId: string, serviceId: string) {
  const service = await ctx.db.service.findFirst({
    where: {
      id: serviceId,
      deletedAt: null,
      environment: {
        project: {
          deletedAt: null,
          workspace: { members: { some: { userId, role: { in: ["OWNER", "ADMIN"] } } } },
        },
      },
    },
    select: {
      id: true,
      environment: {
        select: {
          databases: {
            where: { provider: "POSTGRES", status: "ACTIVE" },
            select: { id: true },
            orderBy: { createdAt: "asc" },
          },
          project: { select: { workspace: { select: { id: true } } } },
        },
      },
    },
  });
  if (!service) return null;
  return {
    service,
    database: service.environment.databases[0] ?? null,
    workspaceId: service.environment.project.workspace.id as string,
  };
}

export const dataRouter = createTRPCRouter({
  inventory: protectedProcedure.input(z.object({ projectId: z.string() })).query(async ({ ctx, input }) => {
    const userId = ctx.session.user.id;
    const project = await ctx.db.project.findFirst({
      where: { id: input.projectId, deletedAt: null, workspace: { members: { some: { userId } } } },
      select: {
        id: true,
        name: true,
        workspace: { select: { name: true, slug: true, members: { where: { userId }, select: { role: true } } } },
        buckets: { select: { id: true, name: true, r2BucketRef: true, createdAt: true }, orderBy: { createdAt: "asc" } },
        environments: {
          orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
          select: {
            id: true,
            name: true,
            isDefault: true,
            databases: {
              orderBy: { createdAt: "asc" },
              select: {
                id: true,
                name: true,
                provider: true,
                status: true,
                region: true,
                storageGb: true,
                host: true,
                port: true,
                containerId: true,
                lastHealthAt: true,
                connectionUrl: true,
              },
            },
            services: {
              where: { deletedAt: null },
              orderBy: { createdAt: "asc" },
              select: {
                id: true,
                name: true,
                volumes: { orderBy: { createdAt: "asc" }, select: { id: true, name: true, mountPath: true, sizeGb: true, usedBytes: true, usageMeasuredAt: true, enforcementState: true, createdAt: true } },
              },
            },
          },
        },
      },
    });
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });

    const runnerConfigured = Boolean(getRunnerBaseUrl());
    return {
      id: project.id,
      name: project.name,
      workspace: { name: project.workspace.name, slug: project.workspace.slug },
      myRole: project.workspace.members[0]?.role ?? null,
      runnerConfigured,
      storageConfigured: storageProvider.isStorageConfigured(),
      storageEndpoint: storageProvider.describeBucket({ name: "x", projectId: "x" }, readStorageConfig()).endpoint,
      backupsConfigured: isBackupsConfigured(),
      buckets: project.buckets,
      environments: project.environments.map((env) => ({
        id: env.id,
        name: env.name,
        isDefault: env.isDefault,
        databases: env.databases.map(({ connectionUrl, containerId, ...db }) => ({
          ...db,
          maskedUrl: maskConnectionUrl(maybeDecrypt(connectionUrl)),
          simulated: /\.syncbay-db\.internal\b/.test(maybeDecrypt(connectionUrl)),
          runnerManaged: Boolean(containerId && runnerConfigured),
        })),
        services: env.services.map((svc) => ({ ...svc, volumes: svc.volumes.map((v) => ({ ...v, usedBytes: v.usedBytes === null ? null : Number(v.usedBytes) })) })),
      })),
    };
  }),

  /**
   * List R2 backup objects for a service's Postgres database. Backup objects
   * are keyed `backups/<databaseId>/...` (see lib/database/backup.ts) — this
   * used to list `backups/<serviceId>/`, which never matches anything.
   */
  listBackups: protectedProcedure
    .input(z.object({ serviceId: z.string() }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: { project: { deletedAt: null, workspace: { members: { some: { userId } } } } },
        },
        select: {
          id: true,
          environment: {
            select: {
              databases: {
                where: { provider: "POSTGRES", status: "ACTIVE" },
                select: { id: true },
                orderBy: { createdAt: "asc" },
              },
            },
          },
        },
      });
      if (!service) throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" });

      const databaseId = service.environment.databases[0]?.id ?? null;
      const empty = [] as Array<{ key: string; size: number; createdAt: string }>;
      const r2 = getBackupR2Client();
      if (!r2) return { configured: false as const, databaseId, backups: empty };
      if (!databaseId) return { configured: true as const, databaseId, backups: empty };

      const result = await r2.client.send(
        new ListObjectsV2Command({ Bucket: r2.bucket, Prefix: `backups/${databaseId}/`, MaxKeys: 100 })
      );

      return {
        configured: true as const,
        databaseId,
        backups: (result.Contents ?? [])
          .filter((obj) => obj.Key && isExactBackupKey(obj.Key, databaseId))
          .map((obj) => ({
            key: obj.Key ?? "",
            size: obj.Size ?? 0,
            createdAt: obj.LastModified?.toISOString() ?? new Date(0).toISOString(),
          })),
      };
    }),

  /**
   * Restore ingress: mint a short-lived presigned PUT for an external dump.
   * OWNER/ADMIN only; the key is server-generated under
   * `backups/<databaseId>/`, and size + SHA-256 are signed into the PUT so
   * only the declared bytes can land there. Upload, then call restoreBackup
   * with the returned backupKey (it HEAD-validates and deletes the dump
   * object after a successful restore).
   */
  createRestoreUpload: protectedProcedure
    .input(
      z.object({
        serviceId: z.string(),
        sizeBytes: z.number().int().positive(),
        checksumSha256: z.string().regex(/^[0-9a-fA-F]{64}$/, "checksumSha256 must be 64 hex characters"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      if (!isBackupsConfigured()) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Backups not configured" });
      }
      const resolved = await resolveOwnerAdminDatabase(ctx, userId, input.serviceId);
      if (!resolved) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only workspace owners and admins can request restore uploads" });
      }
      if (!resolved.database) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No active Postgres database for this service" });
      }
      const result = await createRestoreIngressUpload(resolved.database.id, input);
      if (!result.ok) throw new TRPCError({ code: "BAD_REQUEST", message: result.error });

      await ctx.db.auditLogEntry.create({
        data: {
          workspaceId: resolved.workspaceId,
          actorUserId: userId,
          action: "database.restore_ingress_requested",
          metadata: {
            serviceId: input.serviceId,
            databaseId: resolved.database.id,
            backupKey: result.upload.backupKey,
            sizeBytes: input.sizeBytes,
            checksumSha256: input.checksumSha256.toLowerCase(),
            expiresAt: result.upload.expiresAt,
          },
        },
      });
      return result.upload;
    }),

  /** Restore a backup into the service's Postgres database via the runner (empty target only). */
  restoreBackup: protectedProcedure
    .input(
      z.object({
        serviceId: z.string(),
        backupKey: z.string(),
        /** Optional expectations for an ingress dump; HEAD-validated before restore. */
        expectedSizeBytes: z.number().int().positive().optional(),
        expectedChecksumSha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      if (!process.env.R2_BACKUP_BUCKET) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Backups not configured" });
      }

      // Require OWNER or ADMIN (same resolution as restore ingress).
      const resolved = await resolveOwnerAdminDatabase(ctx, userId, input.serviceId);
      if (!resolved) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only workspace owners and admins can request backup restores" });
      }
      const database = resolved.database;
      if (!database) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No active Postgres database for this service" });
      }
      // Backup objects are keyed by database id (backup.ts): exact own-prefix
      // only, no traversal, no nested keys, no other database's backups.
      if (!isExactBackupKey(input.backupKey, database.id)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid backup key for this database" });
      }

      const ingress = isRestoreIngressKey(input.backupKey, database.id);
      if (ingress) {
        // Uploaded dumps are untrusted until HEAD proves size + checksum.
        const validated = await validateRestoreIngressObject(database.id, input.backupKey, {
          sizeBytes: input.expectedSizeBytes,
          checksumSha256: input.expectedChecksumSha256,
        });
        if (!validated.ok) throw new TRPCError({ code: "BAD_REQUEST", message: validated.error });
      }

      await ctx.db.auditLogEntry.create({
        data: {
          workspaceId: resolved.workspaceId,
          actorUserId: userId,
          action: "database.restore_requested",
          metadata: { serviceId: input.serviceId, databaseId: database.id, backupKey: input.backupKey, ingress },
        },
      });

      const result = await restoreDatabase(database.id, input.backupKey);
      if (!result.ok) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: result.error || "Restore failed" });
      }

      // An ingress dump has served its purpose: delete it so uploaded bytes
      // never linger as a restorable backup. Regular backups are kept. A
      // delete failure does not undo the restore — surface it as a warning.
      let ingressObjectDeleted: boolean | null = null;
      let warning: string | undefined;
      if (ingress) {
        const deleted = await deleteRestoreIngressObject(database.id, input.backupKey);
        ingressObjectDeleted = deleted.ok;
        if (!deleted.ok) warning = `Restore succeeded but the uploaded dump object could not be deleted: ${deleted.error}`;
        await ctx.db.auditLogEntry
          .create({
            data: {
              workspaceId: resolved.workspaceId,
              actorUserId: userId,
              action: "database.restore_ingress_deleted",
              metadata: { serviceId: input.serviceId, databaseId: database.id, backupKey: input.backupKey, deleted: deleted.ok },
            },
          })
          .catch(() => null);
      }
      return { status: "restored" as const, message: "Backup restored into the target database.", ingressObjectDeleted, ...(warning ? { warning } : {}) };
    }),
});
      }

      // Prevent path traversal; exact own-prefix is enforced against the
      // resolved database id below.
      if (input.backupKey.includes("..")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid backup key" });
      }

      // Require OWNER or ADMIN
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: {
            project: {
              deletedAt: null,
              workspace: { members: { some: { userId, role: { in: ["OWNER", "ADMIN"] } } } },
            },
          },
        },
        select: {
          id: true,
          environment: {
            select: {
              databases: {
                where: { provider: "POSTGRES", status: "ACTIVE" },
                select: { id: true },
                orderBy: { createdAt: "asc" },
              },
              project: { select: { workspace: { select: { id: true } } } },
            },
          },
        },
      });

      if (!service) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only workspace owners and admins can request backup restores" });
      }

      const database = service.environment.databases[0];
      if (!database) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No active Postgres database for this service" });
      }
      // Backup objects are keyed by database id (backup.ts); listBackups historically
      // used the service prefix, so accept either own-prefix, nothing else.
      if (!input.backupKey.startsWith(`backups/${database.id}/`)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid backup key for this database" });
      }

      await ctx.db.auditLogEntry.create({
        data: {
          workspaceId: service.environment.project.workspace.id,
          actorUserId: userId,
          action: "database.restore_requested",
          metadata: { serviceId: input.serviceId, databaseId: database.id, backupKey: input.backupKey },
        },
      });

      const result = await restoreDatabase(database.id, input.backupKey);
      if (!result.ok) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: result.error || "Restore failed" });
      }
      return { status: "restored" as const, message: "Backup restored into the target database." };
    }),
});
