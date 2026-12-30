/**
 * Syncbay PaaS — Managed Database Provider (R6 Core)
 * Provisions, parses, and manages PostgreSQL, Redis/Valkey, and MySQL database instances.
 * With RUNNER_URL set, the runner provisions the database: Docker containers (postgres:16-alpine,
 * redis:7-alpine, mysql:8; pgvector/pgvector:pg16 for `extensions: ["vector"]`, valkey/valkey:8-alpine
 * for `engine: "valkey"`) or, without Docker, native Postgres/Redis processes. Without a runner, outside production a simulated
 * `sb-db-*` instance is returned (it has no server; Query Studio refuses it); in
 * production provisioning fails closed instead of fabricating a database.
 */

import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getRunnerBaseUrl, runnerJson } from "@/lib/runner-client";
import { encrypt, maybeDecrypt } from "@/lib/crypto/env-encryption";

const PARTNER_API_KEY = process.env.DATABASE_PARTNER_API_KEY;

export interface DatabaseCredentials {
  partnerDbId: string;
  connectionUrl: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  sslMode: string;
  cliCommand: string;
  flags: string[];
}

/**
 * Parses a database connection URL into structured credentials and connection helpers.
 */
export function parseDatabaseUrl(
  connectionUrl: string,
  providerHint?: "POSTGRES" | "REDIS" | "MYSQL"
): DatabaseCredentials {
  try {
    const parsed = new URL(connectionUrl);
    const protocol = parsed.protocol.replace(/:$/, "").toLowerCase();

    let provider: "POSTGRES" | "REDIS" | "MYSQL" = "POSTGRES";
    if (protocol.includes("postgres")) provider = "POSTGRES";
    else if (protocol.includes("mysql")) provider = "MYSQL";
    else if (protocol.includes("redis")) provider = "REDIS";
    else if (providerHint) provider = providerHint;

    const host = parsed.hostname;
    const port = parsed.port
      ? parseInt(parsed.port, 10)
      : provider === "POSTGRES"
      ? 5432
      : provider === "MYSQL"
      ? 3306
      : 6379;

    const user = parsed.username ? decodeURIComponent(parsed.username) : provider === "POSTGRES" ? "postgres" : provider === "MYSQL" ? "root" : "default";
    const password = parsed.password ? decodeURIComponent(parsed.password) : "";
    const database = parsed.pathname ? parsed.pathname.replace(/^\//, "") : "main";
    const sslMode = parsed.searchParams.get("sslmode") || (provider === "POSTGRES" ? "require" : "disabled");

    let cliCommand = "";
    if (provider === "POSTGRES") {
      cliCommand = `psql "${connectionUrl}"`;
    } else if (provider === "MYSQL") {
      cliCommand = `mysql -h ${host} -P ${port} -u ${user} -p${password ? "*****" : ""} ${database}`;
    } else if (provider === "REDIS") {
      cliCommand = `redis-cli -u "${connectionUrl}"`;
    }

    return {
      partnerDbId: host.split(".")[0] || "managed-db",
      connectionUrl,
      host,
      port,
      user,
      password,
      database,
      sslMode,
      cliCommand,
      flags: [provider.toLowerCase(), `port:${port}`, `ssl:${sslMode}`],
    };
  } catch {
    // Regex fallback
    const match = connectionUrl.match(/^([a-zA-Z0-9+.-]+):\/\/([^:]+):([^@]+)@([^:/]+)(?::(\d+))?(?:\/(.*))?$/);
    const protocol = match?.[1] || "postgresql";
    const user = match?.[2] || "postgres";
    const password = match?.[3] || "";
    const host = match?.[4] || "localhost";
    const port = match?.[5] ? parseInt(match[5], 10) : 5432;
    const database = match?.[6]?.split("?")[0] || "main";

    return {
      partnerDbId: host.split(".")[0] || "managed-db",
      connectionUrl,
      host,
      port,
      user,
      password,
      database,
      sslMode: "require",
      cliCommand: `psql "${connectionUrl}"`,
      flags: ["parsed-fallback"],
    };
  }
}

type ManagedProvider = "POSTGRES" | "REDIS" | "MYSQL";

export interface ProvisionResult extends DatabaseCredentials {
  containerId: string | null;
  mode: "runner" | "mock";
  readonlyConnectionUrl?: string;
}

interface RunnerDatabaseResponse {
  id: string;
  connectionUrl: string;
  readonlyConnectionUrl?: string;
  host: string;
  port: number;
  containerId: string;
  mode: "docker" | "native" | "mock";
}

/**
 * Provisions a managed database on the runner (RUNNER_URL) or as a local simulation.
 * `id` (the DatabaseInstance id) becomes the runner-side database id.
 */
export async function provisionManagedDatabase(params: {
  id?: string;
  projectId?: string;
  environmentId?: string;
  name: string;
  provider: ManagedProvider;
  region?: string;
  /** Postgres extensions to install (runner 1.6.0+): "vector" = pgvector. */
  extensions?: string[];
  /** Redis-compatible server to run: "valkey" (runner 1.6.0+). */
  engine?: "valkey";
}): Promise<ProvisionResult> {
  const provider = params.provider;
  const region = params.region || "us-east-1";

  if (getRunnerBaseUrl()) {
    const runnerDb = await runnerJson<RunnerDatabaseResponse>("/api/databases", {
      method: "POST",
      body: {
        id: params.id,
        name: params.name,
        provider,
        ...(params.extensions?.length ? { extensions: params.extensions } : {}),
        ...(params.engine ? { engine: params.engine } : {}),
      },
      timeoutMs: 320000,
    });
    const creds = parseDatabaseUrl(runnerDb.connectionUrl, provider);
    return {
      ...creds,
      partnerDbId: runnerDb.id,
      host: runnerDb.host,
      port: runnerDb.port,
      sslMode: "disable",
      containerId: runnerDb.containerId,
      mode: "runner",
      ...(runnerDb.readonlyConnectionUrl ? { readonlyConnectionUrl: runnerDb.readonlyConnectionUrl } : {}),
    };
  }

  if (process.env.NODE_ENV === "production") {
    // Fail closed: never fabricate a mock database in production. Without a runner
    // (and no real partner path) there is no server behind the connection URL, so
    // marking it ACTIVE/healthy and injecting it into services would be a fake claim.
    throw new Error(
      "Managed database provisioning requires a runner: RUNNER_URL is not configured in production, " +
        "so no real database can be provisioned (simulated databases are disabled in production)"
    );
  }

  if (PARTNER_API_KEY) {
    // Cloud partner integration (Neon, Upstash, PlanetScale)
    throw new Error("External partner database provisioning requires cloud credentials");
  }

  const mockId = `sb-db-${provider.toLowerCase()}-${randomBytes(6).toString("hex")}`;
  const mockPass = randomBytes(18).toString("base64url");
  const mockHost = `${mockId}.${region}.syncbay-db.internal`;

  let mockUrl = "";
  if (provider === "POSTGRES") {
    mockUrl = `postgresql://postgres:${mockPass}@${mockHost}:5432/main?sslmode=require`;
  } else if (provider === "MYSQL") {
    mockUrl = `mysql://root:${mockPass}@${mockHost}:3306/main`;
  } else {
    mockUrl = `redis://default:${mockPass}@${mockHost}:6379`;
  }

  return { ...parseDatabaseUrl(mockUrl, provider), containerId: null, mode: "mock" };
}

interface ManagedDatabaseRef {
  id: string;
  partnerDbId?: string | null;
  containerId?: string | null;
}

function isRunnerManaged(ref: ManagedDatabaseRef): boolean {
  return Boolean(ref.containerId && getRunnerBaseUrl());
}

export interface DatabaseHealthResult {
  healthy: boolean;
  status: "ACTIVE" | "UNHEALTHY";
  mode: "runner" | "mock";
  latencyMs?: number;
  message?: string;
}

/**
 * Probes a managed database. Runner-managed instances are checked with
 * pg_isready / redis-cli ping on the runner; simulated instances are healthy only
 * outside production (in production a simulated instance is never healthy).
 */
export async function checkDatabaseHealth(ref: ManagedDatabaseRef): Promise<DatabaseHealthResult> {
  if (!isRunnerManaged(ref)) {
    if (process.env.NODE_ENV === "production") {
      return {
        healthy: false,
        status: "UNHEALTHY",
        mode: "mock",
        message: "Simulated database instance has no real server (simulated databases are disabled in production)",
      };
    }
    return { healthy: true, status: "ACTIVE", mode: "mock", latencyMs: 0 };
  }
  const runnerId = encodeURIComponent(ref.partnerDbId || ref.id);
  try {
    const res = await runnerJson<{ healthy: boolean; latencyMs?: number; output?: string }>(
      `/api/databases/${runnerId}/health`,
      { method: "GET", timeoutMs: 15000 }
    );
    return {
      healthy: Boolean(res.healthy),
      status: res.healthy ? "ACTIVE" : "UNHEALTHY",
      mode: "runner",
      latencyMs: res.latencyMs,
      message: res.output,
    };
  } catch (err: any) {
    return { healthy: false, status: "UNHEALTHY", mode: "runner", message: err.message };
  }
}

/**
 * Tears down a managed database (runner container + volume) or a simulated instance.
 */
export async function destroyManagedDatabase(ref: ManagedDatabaseRef): Promise<{ success: boolean }> {
  if (isRunnerManaged(ref)) {
    const runnerId = encodeURIComponent(ref.partnerDbId || ref.id);
    await runnerJson(`/api/databases/${runnerId}`, { method: "DELETE", timeoutMs: 90000 });
  }
  return { success: true };
}

// ─── Environment variable injection ───────────────────────────────────────────

interface InjectableDatabase {
  name: string;
  provider: ManagedProvider;
  connectionUrl: string;
  status?: string | null;
  createdAt?: Date | string;
}

/** Keys injected for a database: `<NAME>_URL`, plus DATABASE_URL (Postgres) / REDIS_URL (Redis). */
export function getDatabaseEnvKeys(name: string, provider: ManagedProvider): string[] {
  const keys = [name.toUpperCase().replace(/[^A-Z0-9]/g, "_") + "_URL"];
  if (provider === "POSTGRES") keys.push("DATABASE_URL");
  if (provider === "REDIS") keys.push("REDIS_URL");
  return Array.from(new Set(keys));
}

/**
 * Deploy-time merge: adds connection URLs of the environment's databases to `envMap`
 * without overriding keys the user already set. Oldest database wins a shared key.
 * Returns the keys that were injected.
 */
export function applyDatabaseEnv(envMap: Record<string, string>, databases: InjectableDatabase[]): string[] {
  const injected: string[] = [];
  const usable = databases
    .filter((d) => d.connectionUrl && d.status !== "FAILED" && d.status !== "DELETING")
    .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
  for (const d of usable) {
    for (const key of getDatabaseEnvKeys(d.name, d.provider)) {
      if (!(key in envMap)) {
        envMap[key] = maybeDecrypt(d.connectionUrl);
        injected.push(key);
      }
    }
  }
  return injected;
}

type VariableClient = Pick<PrismaClient, "environmentVariable" | "service">;

interface DatabaseVariableTarget {
  workspaceId: string;
  environmentId: string;
  name: string;
  provider: ManagedProvider;
  connectionUrl: string;
}

/**
 * Persists injected variables for existing services (and `<NAME>_URL` at workspace level).
 * Existing keys are left untouched; services created later receive the URLs at deploy time.
 */
export async function attachDatabaseVariables(client: VariableClient, target: DatabaseVariableTarget): Promise<number> {
  const keys = getDatabaseEnvKeys(target.name, target.provider);
  let created = 0;

  const wsKey = keys[0];
  const existingWsVar = await client.environmentVariable.findFirst({
    where: { workspaceId: target.workspaceId, serviceId: null, key: wsKey },
  });
  if (!existingWsVar) {
    await client.environmentVariable.create({
      data: { workspaceId: target.workspaceId, key: wsKey, value: encrypt(target.connectionUrl), isSecret: true, isReference: true },
    });
    created++;
  }

  const services = await client.service.findMany({
    where: { environmentId: target.environmentId, deletedAt: null },
    select: { id: true },
  });
  for (const svc of services) {
    for (const key of keys) {
      const existing = await client.environmentVariable.findFirst({ where: { serviceId: svc.id, key } });
      if (existing) continue;
      await client.environmentVariable.create({
        data: { serviceId: svc.id, key, value: encrypt(target.connectionUrl), isSecret: true, isReference: true },
      });
      created++;
    }
  }
  return created;
}

/** Removes variables injected for a database (only rows still pointing at its URL). */
export async function detachDatabaseVariables(client: VariableClient, target: DatabaseVariableTarget): Promise<number> {
  const keys = getDatabaseEnvKeys(target.name, target.provider);
  const services = await client.service.findMany({
    where: { environmentId: target.environmentId },
    select: { id: true },
  });
  const serviceIds = services.map((s) => s.id);

  // Stored values are encrypted with a random IV, so match on the decrypted
  // value rather than ciphertext equality.
  const plainUrl = maybeDecrypt(target.connectionUrl);
  const candidates = await client.environmentVariable.findMany({
    where: {
      key: { in: keys },
      OR: [
        ...(serviceIds.length ? [{ serviceId: { in: serviceIds } }] : []),
        { workspaceId: target.workspaceId, serviceId: null },
      ],
    },
    select: { id: true, value: true },
  });
  const ids = candidates.filter((v) => maybeDecrypt(v.value) === plainUrl).map((v) => v.id);
  if (!ids.length) return 0;
  const result = await client.environmentVariable.deleteMany({ where: { id: { in: ids } } });
  return result.count;
}

type DatabaseCreateClient = Pick<PrismaClient, "databaseInstance" | "environmentVariable" | "service">;

export class DatabaseProvisionError extends Error {}

/**
 * The one database creation path (database.create and template deploys): records the instance as
 * PROVISIONING, provisions it on the runner (or simulates it), marks it ACTIVE (FAILED on error,
 * then throws DatabaseProvisionError) and injects its URL variables into the environment's services.
 */
export async function createManagedDatabase(
  client: DatabaseCreateClient,
  target: { workspaceId: string; projectId: string; environmentId: string },
  input: { name: string; provider: ManagedProvider; region?: string; extensions?: string[]; engine?: "valkey" }
) {
  const region = input.region || "us-east-1";
  const extensions = input.provider === "POSTGRES" ? [...new Set(input.extensions || [])] : [];
  const pending = await client.databaseInstance.create({
    data: {
      environmentId: target.environmentId,
      name: input.name,
      provider: input.provider,
      region,
      connectionUrl: "",
      status: "PROVISIONING",
      extensions,
    },
  });

  let provisionResult: ProvisionResult;
  try {
    provisionResult = await provisionManagedDatabase({
      id: pending.id,
      projectId: target.projectId,
      environmentId: target.environmentId,
      name: input.name,
      provider: input.provider,
      region,
      extensions,
      engine: input.provider === "REDIS" ? input.engine : undefined,
    });
  } catch (err: any) {
    await client.databaseInstance.update({ where: { id: pending.id }, data: { status: "FAILED" } }).catch(() => null);
    throw new DatabaseProvisionError(`Database provisioning failed: ${err?.message || err}`);
  }

  if (provisionResult.mode === "mock" && process.env.NODE_ENV === "production") {
    await client.databaseInstance.update({ where: { id: pending.id }, data: { status: "FAILED" } }).catch(() => null);
    throw new DatabaseProvisionError(
      "Database provisioning failed: simulated databases are disabled in production (RUNNER_URL is not configured)"
    );
  }

  const instance = await client.databaseInstance.update({
    where: { id: pending.id },
    data: {
      partnerDbId: provisionResult.partnerDbId,
      connectionUrl: encrypt(provisionResult.connectionUrl),
      ...(provisionResult.readonlyConnectionUrl ? { readonlyConnectionUrl: encrypt(provisionResult.readonlyConnectionUrl) } : {}),
      host: provisionResult.host,
      port: provisionResult.port,
      containerId: provisionResult.containerId,
      status: "ACTIVE",
      lastHealthAt: new Date(),
    },
  });

  // <NAME>_URL + DATABASE_URL / REDIS_URL into existing services (never overriding user keys)
  await attachDatabaseVariables(client, {
    workspaceId: target.workspaceId,
    environmentId: target.environmentId,
    name: input.name,
    provider: input.provider,
    connectionUrl: provisionResult.connectionUrl,
  });
  // Callers (dashboard create, template provision) use the URL directly;
  // the row at rest holds ciphertext.
  return {
    ...instance,
    connectionUrl: provisionResult.connectionUrl,
    readonlyConnectionUrl: provisionResult.readonlyConnectionUrl ?? instance.readonlyConnectionUrl,
  };
}

/**
 * PROJECT.md interface contract object
 */
export const databaseProvider = {
  provision: provisionManagedDatabase,
  destroy: destroyManagedDatabase,
  health: checkDatabaseHealth,
  parseDatabaseUrl,
};
