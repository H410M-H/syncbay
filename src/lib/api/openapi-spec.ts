/**
 * OpenAPI 3.1 description of the public REST API (`/api/v1/*`).
 *
 * Kept as a pure builder so tests can assert the contract (every POST has a
 * requestBody schema, required fields match the route handlers) without
 * standing up the Next server. Field lists mirror the handlers in
 * `src/app/api/v1/{projects,services,deployments,databases,tokens}/route.ts`.
 */

import { INSTANCE_TIER_IDS } from "@/lib/tiers";

const jsonBody = (schema: Record<string, unknown>) => ({
  required: true,
  content: { "application/json": { schema } },
});

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
});

export function buildOpenApiSpec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Syncbay PaaS Public API",
      version: "1.0.0",
      description:
        "Public REST API for automating deployments, managing projects and services, and listing managed databases on Syncbay. Authenticate with a workspace API token (Bearer). Token scope is capped by the owner's workspace role: MEMBER tokens are at most DEPLOY_ONLY, FULL_ACCESS requires OWNER/ADMIN, and tokens expire (90 days by default).",
      contact: {
        name: "Syncbay Platform Engineering",
        url: "https://www.syncbay.app",
      },
    },
    servers: [
      {
        url: "https://www.syncbay.app/api/v1",
        description: "Production",
      },
      {
        url: "http://localhost:3000/api/v1",
        description: "Local Development Server",
      },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "API Token (sb_live_...)",
          description: "Workspace API token with the scope the endpoint requires.",
        },
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error"],
          properties: {
            error: { type: "string" },
            code: { type: "string" },
          },
        },
        Project: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            description: { type: ["string", "null"] },
            tags: { type: "array", items: { type: "string" } },
            servicesCount: { type: "integer" },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        CreateProjectRequest: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1, description: "Unique within the workspace." },
            description: { type: "string" },
            tags: { type: "array", items: { type: "string" } },
          },
        },
        Service: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            sourceType: { type: "string" },
            branch: { type: ["string", "null"] },
            instanceType: { type: "string", enum: [...INSTANCE_TIER_IDS] },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        CreateServiceRequest: {
          type: "object",
          required: ["projectId", "name"],
          properties: {
            projectId: { type: "string" },
            name: { type: "string", minLength: 1, description: "Stored lower-cased." },
            environment: { type: "string", default: "production" },
            sourceType: { type: "string", default: "github" },
            repoUrl: { type: "string", description: "GitHub repository URL for push deploys." },
            branch: { type: "string", default: "main", description: "Exact branch that auto-deploys on push." },
            rootDir: { type: "string", description: "Path inside the repository." },
            buildCommand: { type: "string" },
            startCommand: { type: "string" },
            port: { type: "integer", minimum: 1, maximum: 65535, default: 3000 },
            instanceType: { type: "string", enum: [...INSTANCE_TIER_IDS], default: "lite" },
          },
        },
        Deployment: {
          type: "object",
          properties: {
            id: { type: "string" },
            serviceId: { type: "string" },
            status: {
              type: "string",
              enum: ["QUEUED", "BUILDING", "DEPLOYING", "ACTIVE", "FAILED", "CRASHED", "SLEEPING"],
            },
            startedAt: { type: ["string", "null"], format: "date-time" },
            completedAt: { type: ["string", "null"], format: "date-time" },
          },
        },
        CreateDeploymentRequest: {
          type: "object",
          description: "Provide serviceId for a new deployment, or deploymentId with redeploy to redeploy an existing one.",
          properties: {
            serviceId: { type: "string" },
            deploymentId: { type: "string" },
            redeploy: { type: "boolean", description: "With deploymentId: redeploy that deployment's service." },
            rebuild: { type: "boolean", description: "Force a clean rebuild instead of reusing the previous build." },
            cleanBuild: { type: "boolean" },
            commitSha: { type: "string" },
            commitMessage: { type: "string" },
          },
        },
        Database: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            provider: { type: "string", enum: ["POSTGRES", "REDIS", "MYSQL"] },
            status: { type: "string" },
            region: { type: "string" },
            project: { type: "string" },
            environment: { type: "string" },
            storageGb: { type: "integer" },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        CreateDatabaseRequest: {
          type: "object",
          required: ["name", "projectId"],
          properties: {
            name: { type: "string", minLength: 1 },
            projectId: { type: "string" },
            environment: { type: "string", default: "production" },
            provider: { type: "string", enum: ["POSTGRES", "REDIS", "MYSQL"], default: "POSTGRES" },
            region: { type: "string", default: "us-east-1" },
            storageGb: { type: "integer", minimum: 1, default: 1 },
          },
        },
        CreateTokenRequest: {
          type: "object",
          description:
            "Session-authenticated (dashboard sign-in), not bearer-token authenticated. Scope is capped by your workspace role; VIEWERs cannot create tokens.",
          properties: {
            name: { type: "string", maxLength: 64, default: "Default API Token" },
            scope: { type: "string", enum: ["READ_ONLY", "DEPLOY_ONLY", "FULL_ACCESS"], default: "READ_ONLY" },
            workspaceId: { type: "string", description: "Defaults to your first workspace." },
            expiresInDays: { type: "integer", minimum: 1, maximum: 365, default: 90 },
          },
        },
      },
    },
    security: [{ BearerAuth: [] }],
    paths: {
      "/projects": {
        get: {
          summary: "List Workspace Projects",
          description: "Retrieve all projects belonging to the authenticated workspace.",
          responses: {
            200: {
              description: "List of projects returned successfully",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      workspace: {
                        type: "object",
                        properties: { id: { type: "string" }, name: { type: "string" } },
                      },
                      projects: { type: "array", items: { $ref: "#/components/schemas/Project" } },
                    },
                  },
                },
              },
            },
            401: errorResponse("Unauthorized or invalid API token"),
          },
        },
        post: {
          summary: "Create Project",
          description: "Creates a new project within the authenticated workspace. Requires FULL_ACCESS.",
          requestBody: jsonBody({ $ref: "#/components/schemas/CreateProjectRequest" }),
          responses: {
            201: { description: "Project created successfully" },
            400: errorResponse("Invalid project parameters"),
            403: errorResponse("Token lacks write scope"),
            409: errorResponse("A project with this name already exists in the workspace (existingProjectId)"),
          },
        },
      },
      "/services": {
        get: {
          summary: "List Project Services",
          parameters: [
            {
              name: "projectId",
              in: "query",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            200: { description: "Services returned" },
            401: errorResponse("Unauthorized or invalid API token"),
          },
        },
        post: {
          summary: "Create Service",
          description: "Requires DEPLOY_ONLY or FULL_ACCESS.",
          requestBody: jsonBody({ $ref: "#/components/schemas/CreateServiceRequest" }),
          responses: {
            201: { description: "Service created" },
            400: errorResponse("Missing projectId/name or invalid rootDir"),
            403: errorResponse("Token scope insufficient"),
            404: errorResponse("Project not found"),
          },
        },
      },
      "/deployments": {
        get: {
          summary: "List Service Deployments",
          parameters: [
            {
              name: "serviceId",
              in: "query",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            200: { description: "Deployments returned" },
            401: errorResponse("Unauthorized or invalid API token"),
          },
        },
        post: {
          summary: "Trigger New Deployment",
          description: "Dispatches an asynchronous build and deployment pipeline. Requires DEPLOY_ONLY or FULL_ACCESS.",
          requestBody: jsonBody({ $ref: "#/components/schemas/CreateDeploymentRequest" }),
          responses: {
            202: { description: "Deployment queued and triggered" },
            400: errorResponse("Field 'serviceId' or 'deploymentId' is required"),
            403: errorResponse("Token lacks DEPLOY_ONLY or FULL_ACCESS scope"),
            404: errorResponse("Service or previous deployment not found in workspace"),
            412: errorResponse("Runner not configured (code RUNNER_NOT_CONFIGURED); the error says what to set. No deployment is created"),
          },
        },
      },
      "/databases": {
        get: {
          summary: "List Managed Databases",
          responses: {
            200: {
              description: "Databases returned",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      databases: { type: "array", items: { $ref: "#/components/schemas/Database" } },
                    },
                  },
                },
              },
            },
            401: errorResponse("Unauthorized or invalid API token"),
          },
        },
        post: {
          summary: "Provision Database",
          description: "Requires FULL_ACCESS. The 201 response includes the connectionUrl once; it is stored encrypted at rest.",
          requestBody: jsonBody({ $ref: "#/components/schemas/CreateDatabaseRequest" }),
          responses: {
            201: { description: "Database provisioned" },
            400: errorResponse("Missing name/projectId or invalid provider"),
            403: errorResponse("Token lacks write scope"),
            404: errorResponse("Project not found"),
            409: errorResponse("Project has no environments"),
            502: errorResponse("Database provisioning failed"),
          },
        },
      },
      "/tokens": {
        get: {
          summary: "List Your API Tokens",
          description: "Session-authenticated. Returns token metadata only, never secrets.",
          security: [],
          responses: {
            200: { description: "Tokens returned" },
            401: errorResponse("Unauthorized. Please sign in."),
          },
        },
        post: {
          summary: "Create API Token",
          description: "Session-authenticated. Returns the raw token once. Scope capped by workspace role; tokens expire.",
          security: [],
          requestBody: jsonBody({ $ref: "#/components/schemas/CreateTokenRequest" }),
          responses: {
            201: { description: "Token created; raw token returned once" },
            400: errorResponse("Invalid scope or expiresInDays, or no workspace found"),
            401: errorResponse("Unauthorized. Please sign in."),
            403: errorResponse("Scope exceeds your workspace role, or VIEWERs cannot create tokens"),
          },
        },
      },
    },
  };
}
