import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "@/server/trpc";
import { TRPCError } from "@trpc/server";
import { claimDefaultHostname } from "@/lib/domains/claim";
import { executeSyncVariables } from "@/lib/devops/env-sync";
import { encrypt, maybeDecrypt } from "@/lib/crypto/env-encryption";
import { logEventBus } from "@/lib/telemetry/event-bus";
import { restartServiceInstance, stopServiceInstances } from "@/lib/orchestrator/lifecycle";
import { setServicePaused } from "@/lib/orchestrator/service-actions";
import { surfaceRunnerConfigErrors } from "@/server/runner-preflight";
import { assertServiceLimit } from "@/lib/billing/plan-limits";
import { instanceTypeSchema } from "@/lib/tiers";
import { isDigestPinnedImageRef } from "@/lib/prebuilt-image";

/** A directory inside the repository: relative, no "..", no NUL (the runner checks again). */
export const repoRootDir = z
  .string()
  .max(512)
  .refine((p) => !p || (!/^[\\/]/.test(p) && !p.split(/[\\/]/).includes("..") && !p.includes("\0")), "The root directory must be a path inside the repository");

export const serviceRouter = createTRPCRouter({
  /** List services in an environment */
  list: protectedProcedure
    .input(
      z
        .object({
          environmentId: z.string().optional(),
          workspaceId: z.string().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const where: any = {
        deletedAt: null,
        environment: {
          project: {
            deletedAt: null,
            workspace: { members: { some: { userId: ctx.session.user.id } } },
          },
        },
      };

      if (input?.environmentId) {
        where.environmentId = input.environmentId;
      }
      if (input?.workspaceId) {
        where.environment.project.workspaceId = input.workspaceId;
      }

      const services = await ctx.db.service.findMany({
        where,
        include: {
          domains: true,
          variables: true,
          volumes: true,
          environment: {
            include: {
              project: true,
            },
          },
          deployments: {
            orderBy: { createdAt: "desc" },
            take: 1,
          },
          _count: { select: { builds: true } },
        },
      });

      return services.map((s) => ({
        ...s,
        deployments: s.deployments.map((d) => ({
          ...d,
          errorMessage: d.errorMessage || logEventBus.getError(d.id) || null,
        })),
      }));
    }),

  /** Get a single service by ID with full relations */
  byId: protectedProcedure
    .input(z.object({ serviceId: z.string() }))
    .query(async ({ ctx, input }) => {
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: {
            project: {
              deletedAt: null,
              workspace: { members: { some: { userId: ctx.session.user.id } } },
            },
          },
        },
        include: {
          environment: { include: { project: true } },
          domains: true,
          variables: true,
          volumes: true,
          deployments: {
            orderBy: { createdAt: "desc" },
            take: 10,
          },
          builds: {
            orderBy: { createdAt: "desc" },
            take: 10,
          },
        },
      });

      if (!service) throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" });
      return {
        ...service,
        variables: service.variables.map((v) => ({
          ...v,
          value: v.isSecret ? "***" : maybeDecrypt(v.value),
        })),
        deployments: service.deployments.map((d) => ({
          ...d,
          errorMessage: d.errorMessage || logEventBus.getError(d.id) || null,
        })),
      };
    }),

  /** Create a service and auto-generate default domain — FR-SVC-01 */
  create: protectedProcedure
    .input(
      z.object({
        environmentId: z.string(),
        name: z.string().min(1).max(64),
        sourceType: z.enum(["github", "docker", "empty", "prebuilt-image", "prebuilt-tarball"]),
        repoUrl: z.string().url().optional(),
        branch: z.string().optional(),
        rootDir: repoRootDir.optional(),
        dockerImage: z.string().optional(),
        port: z.number().int().min(1).max(65535).optional(),
        buildCommand: z.string().optional(),
        startCommand: z.string().optional(),
        instanceType: instanceTypeSchema.default("lite"),
        // Services stay up around the clock unless the user opts into scale-to-zero.
        scaleToZero: z.boolean().default(false),
        replicas: z.number().int().min(1).max(8).default(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Confirm environment belongs to a workspace the caller is in
      const env = await ctx.db.environment.findFirst({
        where: {
          id: input.environmentId,
          project: {
            deletedAt: null,
            workspace: {
              members: { some: { userId: ctx.session.user.id, role: { in: ["OWNER", "ADMIN", "MEMBER"] } } },
            },
          },
        },
        include: { project: true },
      });
      if (!env) throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found or insufficient permissions" });
      await assertServiceLimit(ctx.db, env.project.workspaceId);
      if (input.sourceType === "prebuilt-image" && !isDigestPinnedImageRef(input.dockerImage)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Prebuilt image services require dockerImage pinned by digest (repository@sha256:<64 hex>)" });
      }

      const service = await ctx.db.service.create({
        data: {
          environmentId: input.environmentId,
          name: input.name,
          sourceType: input.sourceType,
          repoUrl: input.repoUrl,
          branch: input.branch ?? "main",
          rootDir: input.rootDir,
          dockerImage: input.dockerImage,
          port: input.port,
          buildCommand: input.buildCommand,
          startCommand: input.startCommand,
          instanceType: input.instanceType,
          scaleToZero: input.scaleToZero,
          replicas: input.replicas,
        },
      });

      // The service's own platform host: <service>-<env>.syncbay.app, suffixed when that name is taken.
      await claimDefaultHostname(ctx.db, { id: service.id, name: service.name, environment: { name: env.name } });

      return service;
    }),

  /** Update service configuration */
  update: protectedProcedure
    .input(
      z.object({
        serviceId: z.string(),
        name: z.string().min(1).max(64).optional(),
        buildCommand: z.string().optional().nullable(),
        startCommand: z.string().optional().nullable(),
        rootDir: repoRootDir.optional().nullable(),
        dockerImage: z.string().optional().nullable(),
        sourceType: z.enum(["github", "docker", "empty", "prebuilt-image", "prebuilt-tarball"]).optional(),
        port: z.number().int().min(1).max(65535).optional().nullable(),
        instanceType: instanceTypeSchema.optional(),
        scaleToZero: z.boolean().optional(),
        replicas: z.number().int().min(1).max(8).optional(),
        autoDeployOnPush: z.boolean().optional(),
        idleTimeoutSecs: z.number().int().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: {
            project: {
              workspace: { members: { some: { userId: ctx.session.user.id, role: { in: ["OWNER", "ADMIN", "MEMBER"] } } } },
            },
          },
        },
      });
      if (!service) throw new TRPCError({ code: "NOT_FOUND" });
      if (service.sourceType === "prebuilt-image" && input.dockerImage !== undefined && !isDigestPinnedImageRef(input.dockerImage)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Prebuilt image must be pinned by digest (repository@sha256:<64 hex>)" });
      }
      return ctx.db.service.update({
        where: { id: input.serviceId },
        data: {
          ...(input.name !== undefined && { name: input.name }),
          ...(input.buildCommand !== undefined && { buildCommand: input.buildCommand }),
          ...(input.startCommand !== undefined && { startCommand: input.startCommand }),
          ...(input.rootDir !== undefined && { rootDir: input.rootDir }),
          ...(input.dockerImage !== undefined && { dockerImage: input.dockerImage }),
          ...(input.sourceType !== undefined && { sourceType: input.sourceType }),
          ...(input.port !== undefined && { port: input.port }),
          ...(input.instanceType !== undefined && { instanceType: input.instanceType }),
          ...(input.scaleToZero !== undefined && { scaleToZero: input.scaleToZero }),
          ...(input.replicas !== undefined && { replicas: input.replicas }),
          ...(input.autoDeployOnPush !== undefined && { autoDeployOnPush: input.autoDeployOnPush }),
          ...(input.idleTimeoutSecs !== undefined && { idleTimeoutSecs: input.idleTimeoutSecs }),
        },
      });
    }),

  /** Pause / unpause a service — FR-SVC-09 */
  setPaused: protectedProcedure
    .input(z.object({ serviceId: z.string(), paused: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: {
            project: {
              workspace: { members: { some: { userId: ctx.session.user.id, role: { in: ["OWNER", "ADMIN", "MEMBER"] } } } },
            },
          },
        },
      });
      if (!service) throw new TRPCError({ code: "NOT_FOUND" });

      // Pause stops the instance(s) on the runner and routes traffic to the sleeping splash; resume
      // wakes the sleeping deployment. A runner configuration error is PRECONDITION_FAILED.
      const outcome = await surfaceRunnerConfigErrors(() =>
        setServicePaused(ctx.db, service.id, input.paused, ctx.session.user.id)
      );
      return input.paused
        ? { ...outcome.service, lifecycle: outcome.lifecycle }
        : { ...outcome.service, wokeDeploymentId: outcome.wokeDeploymentId };
    }),

  /** Restart a service container gracefully — 0ms reboot */
  restart: protectedProcedure
    .input(z.object({ serviceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: {
            project: {
              workspace: {
                members: {
                  some: {
                    userId: ctx.session.user.id,
                    role: { in: ["OWNER", "ADMIN", "MEMBER"] },
                  },
                },
              },
            },
          },
        },
      });
      if (!service) throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" });

      const started = Date.now();
      const result = await surfaceRunnerConfigErrors(() => restartServiceInstance(service.id, ctx.session.user.id, ctx.db));
      if (result.mode === "none") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: result.message || "Nothing to restart" });
      }
      await ctx.db.service.update({
        where: { id: input.serviceId },
        data: { isPaused: false, updatedAt: new Date() },
      });

      const message = {
        restart: `Instance of ${service.name} restarted in ${Date.now() - started}ms`,
        queued: `Restart of ${service.name} queued for its pull-mode runner`,
        redeploy: `Instance of ${service.name} could not be restarted in place; redeploying its live build`,
      }[result.mode];
      return {
        success: true,
        ...result,
        message,
        timestamp: new Date().toISOString(),
      };
    }),

  /** Update service scaling and compute limits */
  updateScaling: protectedProcedure
    .input(
      z.object({
        serviceId: z.string(),
        instanceType: instanceTypeSchema.optional(),
        scaleToZero: z.boolean().optional(),
        replicas: z.number().int().min(1).max(8).optional(),
        idleTimeoutSecs: z.number().int().min(60).max(86400).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: {
            project: {
              workspace: {
                members: {
                  some: {
                    userId: ctx.session.user.id,
                    role: { in: ["OWNER", "ADMIN", "MEMBER"] },
                  },
                },
              },
            },
          },
        },
      });
      if (!service) throw new TRPCError({ code: "NOT_FOUND" });

      return ctx.db.service.update({
        where: { id: input.serviceId },
        data: {
          ...(input.instanceType && { instanceType: input.instanceType }),
          ...(input.scaleToZero !== undefined && { scaleToZero: input.scaleToZero }),
          ...(input.replicas !== undefined && { replicas: input.replicas }),
          ...(input.idleTimeoutSecs !== undefined && { idleTimeoutSecs: input.idleTimeoutSecs }),
        },
      });
    }),

  /** Update or insert environment variables for a service — FR-VAR-01 */
  setVariable: protectedProcedure
    .input(
      z.object({
        serviceId: z.string(),
        key: z.string().min(1).max(256),
        value: z.string(),
        isSecret: z.boolean().default(true),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: {
            project: {
              workspace: { members: { some: { userId: ctx.session.user.id, role: { in: ["OWNER", "ADMIN", "MEMBER"] } } } },
            },
          },
        },
      });
      if (!service) throw new TRPCError({ code: "NOT_FOUND" });

      // Locate existing variable by serviceId + key
      const existing = await ctx.db.environmentVariable.findFirst({
        where: {
          serviceId: input.serviceId,
          key: input.key,
        },
      });

      const storedValue = encrypt(input.value);
      if (existing) {
        return ctx.db.environmentVariable.update({
          where: { id: existing.id },
          data: {
            value: storedValue,
            isSecret: input.isSecret,
            isReference: input.value.includes("${{"),
          },
        });
      } else {
        return ctx.db.environmentVariable.create({
          data: {
            serviceId: input.serviceId,
            key: input.key,
            value: storedValue,
            isSecret: input.isSecret,
            isReference: input.value.includes("${{"),
          },
        });
      }
    }),

  /** Delete an environment variable */
  deleteVariable: protectedProcedure
    .input(z.object({ variableId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const variable = await ctx.db.environmentVariable.findUnique({
        where: { id: input.variableId },
        include: {
          service: {
            include: {
              environment: {
                include: { project: { include: { workspace: true } } },
              },
            },
          },
        },
      });
      if (!variable || !variable.service) throw new TRPCError({ code: "NOT_FOUND" });

      const member = await ctx.db.workspaceMember.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: variable.service.environment.project.workspaceId,
            userId: ctx.session.user.id,
          },
        },
      });
      if (!member || member.role === "VIEWER") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Viewers cannot delete environment variables" });
      }

      await ctx.db.environmentVariable.delete({
        where: { id: input.variableId },
      });

      return { success: true };
    }),

  /** Bulk environment variable synchronization — M5 F15 */
  syncVariables: protectedProcedure
    .input(
      z.object({
        serviceId: z.string(),
        variables: z.record(z.string(), z.string()).optional(),
        rawEnv: z.string().optional(),
        mode: z.enum(["merge", "overwrite"]).default("merge"),
        includeWorkspaceShared: z.boolean().default(false),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return executeSyncVariables(ctx.db, ctx.session.user.id, input);
    }),

  /** Soft-delete a service — FR-SVC-08 */
  delete: protectedProcedure
    .input(z.object({ serviceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const service = await ctx.db.service.findFirst({
        where: {
          id: input.serviceId,
          deletedAt: null,
          environment: {
            project: {
              workspace: {
                members: {
                  some: {
                    userId: ctx.session.user.id,
                    role: { in: ["OWNER", "ADMIN", "MEMBER"] },
                  },
                },
              },
            },
          },
        },
      });
      if (!service) throw new TRPCError({ code: "NOT_FOUND" });

      // Stop instances (frees ports and tunnel ingress on the runner) and drop every route
      const report = await surfaceRunnerConfigErrors(() => stopServiceInstances(service.id, "delete", ctx.db));
      const deleted = await ctx.db.service.update({
        where: { id: input.serviceId },
        data: { deletedAt: new Date() },
      });
      return { ...deleted, lifecycle: report };
    }),
});
