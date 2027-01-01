/**
 * Syncbay Runner Agent — Managed Databases & Web Terminal Sessions
 *
 * HMAC-protected routes mounted by RunnerDaemon.handleRequest:
 *   POST   /api/databases                 provision postgres:16-alpine | redis:7-alpine | mysql:8 (Docker),
 *                                         or a native Postgres/Redis server (see native-db.ts).
 *                                         Body `{ id, name, provider, extensions?, engine? }`:
 *                                         `extensions: ["vector"]` uses pgvector/pgvector:pg16 and runs
 *                                         CREATE EXTENSION once the server is up; `engine: "valkey"`
 *                                         (provider REDIS) uses valkey/valkey:8-alpine.
 *   DELETE /api/databases/:id             remove container + named volume (or stop + rm data dir), release port
 *   GET    /api/databases/:id/health      pg_isready / redis-cli ping / mysqladmin ping
 *   POST   /api/terminals                 spawn `docker exec -i <container> sh` or `sh` in the job workspace
 *   POST   /api/terminals/:id/input       write to the session's stdin
 *   GET    /api/terminals/:id/stream      SSE output stream
 *   DELETE /api/terminals/:id             kill the session
 *   GET    /api/volumes/:id/stat          which backend holds the volume, top-level entry count
 *   GET    /api/volumes/:id/files?path=   list a directory (≤ 500 entries: name, type, size, mtime)
 *   GET    /api/volumes/:id/file?path=    read a file (≤ 64 KiB, base64 + truncated flag)
 *                                         (read-only; path guard in volume-files.ts)
 *
 * Signing: canonical `${ts}.${nonce}.${METHOD}.${path}.${payload}` (see signRequest in
 * runner-driver.ts and runner/src/request-auth.ts); POST payload is the raw body, GET/DELETE
 * payload is the request pathname plus its query string (so `?path=` is signed too). The daemon's
 * verifier consumes the `X-Syncbay-Nonce`, so every signed request is single-use.
 * Database mode (RUNNER_DB_MODE, default auto): Docker when `docker info` works,
 * otherwise native processes when initdb/pg_ctl or redis-server exist on the host,
 * otherwise (or RUNNER_DRIVER=mock) a simulated record whose health is always healthy.
 * MySQL needs Docker.
 */

import type * as http from "node:http";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { PortManager, defaultPortManager } from "./port-manager.ts";
import { NativeDatabaseManager } from "./native-db.ts";
import { internalPortForProvider, parsePortRange, rewriteDatabaseUrls, type DatabaseTarget } from "./db-network.ts";
import { VolumeAccessError, VolumeBrowser, hostDiskBytes } from "./volume-files.ts";
import { databaseContainerCapArgs } from "./container-hardening.ts";
import { isRunnerSecretEnvName, stripRunnerSecretEnv } from "./runner-secrets.ts";

export type SignatureVerifier = (
  payload: string,
  signature: string | undefined,
  timestamp: string | undefined
) => boolean;

export interface RunnerServicesOptions {
  portManager?: PortManager;
  /** "auto" probes `docker info`, then native binaries; "native" forces native processes; "mock" forces simulation. */
  mode?: "auto" | "docker" | "native" | "mock";
  /** Native database manager (state dir override in tests). */
  native?: NativeDatabaseManager;
  /** Hostname written into connection URLs (the runner's address for external clients). */
  dbHost?: string;
  /** Allocator for database host ports; defaults to `RUNNER_DB_PORT_RANGE`, else the shared app range. */
  dbPortManager?: PortManager;
  terminalIdleMs?: number;
  workspaceRoot?: string;
  /** Read-only volume access (state dir / access mode overrides in tests). */
  volumes?: VolumeBrowser;
}

type ManagedDbProvider = "POSTGRES" | "REDIS" | "MYSQL";
type DbBackend = "docker" | "native" | "mock";

interface ManagedDbRecord {
  id: string;
  provider: ManagedDbProvider;
  /** Postgres extensions installed at provisioning. */
  extensions?: string[];
  containerName: string;
  containerId: string;
  host: string;
  port: number;
  connectionUrl: string;
  /** Read-only connection URL for the postgres_ro user (Postgres only). */
  readonlyConnectionUrl?: string;
  backend: DbBackend;
  createdAt: string;
}

interface TerminalSession {
  id: string;
  proc: ChildProcess;
  pty: boolean;
  buffer: string;
  clients: Set<http.ServerResponse>;
  idleTimer: NodeJS.Timeout | null;
  exited: boolean;
  exitCode: number | null;
}

/** util-linux `script` allocates a pty so interactive shells behave (prompts, echo, job control). */
const PTY_WRAPPER = process.env.RUNNER_PTY_WRAPPER || "script";
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

/** Postgres extensions a managed database can be created with. */
export const SUPPORTED_PG_EXTENSIONS = ["vector"] as const;

export interface DatabaseImageRequest {
  provider: ManagedDbProvider;
  extensions?: string[];
  engine?: string;
}

/**
 * Docker image for a managed database. pgvector needs its own Postgres build; Valkey is a
 * wire-compatible Redis server. RUNNER_PGVECTOR_IMAGE / RUNNER_VALKEY_IMAGE override the defaults.
 */
export function databaseImageFor(req: DatabaseImageRequest): string {
  if (req.provider === "MYSQL") return "mysql:8";
  if (req.provider === "REDIS") {
    return req.engine === "valkey" ? process.env.RUNNER_VALKEY_IMAGE?.trim() || "valkey/valkey:8-alpine" : "redis:7-alpine";
  }
  return req.extensions?.includes("vector") ? process.env.RUNNER_PGVECTOR_IMAGE?.trim() || "pgvector/pgvector:pg16" : "postgres:16-alpine";
}

/** Provider a managed-db container runs, read back from its image name (recovery after a restart). */
export function providerFromImage(image: string): ManagedDbProvider {
  const lower = image.toLowerCase();
  if (lower.includes("redis") || lower.includes("valkey")) return "REDIS";
  if (lower.includes("mysql")) return "MYSQL";
  return "POSTGRES";
}

/**
 * Validates the `extensions` / `engine` options of POST /api/databases.
 * Returns an error message, or null when the request is acceptable.
 */
export function validateDatabaseOptions(req: DatabaseImageRequest): string | null {
  const exts = req.extensions || [];
  for (const ext of exts) {
    if (!(SUPPORTED_PG_EXTENSIONS as readonly string[]).includes(ext)) {
      return `Unsupported extension: ${String(ext).slice(0, 40)}. Supported: ${SUPPORTED_PG_EXTENSIONS.join(", ")}`;
    }
  }
  if (exts.length && req.provider !== "POSTGRES") return "extensions are only supported for POSTGRES";
  if (req.engine !== undefined && req.engine !== "valkey") return `Unsupported engine: ${String(req.engine).slice(0, 40)}`;
  if (req.engine === "valkey" && req.provider !== "REDIS") return "engine valkey requires provider REDIS";
  return null;
}
const MAX_BUFFER = 64 * 1024;

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv, timeoutMs = 60000): Promise<ExecResult> {
  return new Promise((resolve) => {
    // Child CLIs (docker, psql, curl…) never inherit runner secrets.
    // execFile without shell; cmd/args are runner-constructed CLI invocations, secrets stripped.
    execFile(cmd, args, { env: stripRunnerSecretEnv(env || process.env), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => { // codeql[js/command-line-injection] codeql[js/indirect-command-line-injection]
      const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0;
      resolve({ code, stdout: String(stdout || ""), stderr: String(stderr || (err ? err.message : "")) });
    });
  });
}

/**
 * Shell for the database backup/restore pipelines. Must be bash, never `sh`:
 * the runner image is bookworm-slim where `sh` is dash, and dash rejects
 * `set -o pipefail` ("sh: set: Illegal option -o pipefail"), which killed
 * every restore before curl even ran. Bash is installed explicitly in
 * runner/Dockerfile. pipefail matters: without it a failed curl/gunzip/
 * pg_dump is masked by the last stage's exit code and a truncated dump
 * would report success.
 */
export function databasePipelineCommand(pipe: string): { cmd: string; args: string[] } {
  return { cmd: "bash", args: ["-c", `set -o pipefail; ${pipe}`] };
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function parseJson(body: string): Record<string, any> | null {
  if (!body) return {};
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}


/** Run a command feeding `input` on stdin (SQL never travels in argv). */
function runWithInput(cmd: string, args: string[], input: string, timeoutMs = 30000): Promise<ExecResult> {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { env: stripRunnerSecretEnv(process.env) });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => proc.kill("SIGKILL"), Math.min(Math.max(timeoutMs, 1000), 600_000));
    proc.stdout.on("data", (d) => { stdout += d; if (stdout.length > 8 * 1024 * 1024) proc.kill("SIGKILL"); });
    proc.stderr.on("data", (d) => { stderr += d; if (stderr.length > 8 * 1024 * 1024) proc.kill("SIGKILL"); });
    proc.on("error", (err) => { clearTimeout(timer); resolve({ code: 1, stdout, stderr: stderr || err.message }); });
    proc.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
    proc.stdin.end(input);
  });
}

/** Minimal RFC4180 CSV parser for psql --csv output. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field.replace(/\r$/, "")); field = ""; if (row.length > 1 || row[0] !== "") rows.push(row); row = []; }
    else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function isReadOnlySql(sql: string): boolean {
  return /^\s*(SELECT|WITH|VALUES|TABLE|SHOW|EXPLAIN)\b/i.test(sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " "));
}

export class RunnerServices {
  private readonly portManager: PortManager;
  private readonly mode: "auto" | "docker" | "native" | "mock";
  private readonly native: NativeDatabaseManager;
  private readonly dbHost: string;
  /** Database ports come from their own range when one is configured, so only it needs opening in a firewall. */
  private readonly dbPortManager: PortManager;
  private bridgeGateway: Promise<string | null> | null = null;
  private recovery: Promise<void> | null = null;
  private readonly terminalIdleMs: number;
  private readonly workspaceRoot: string;
  private readonly databases = new Map<string, ManagedDbRecord>();
  private readonly terminals = new Map<string, TerminalSession>();
  private dockerProbe: Promise<boolean> | null = null;
  private scriptProbe: Promise<boolean> | null = null;
  private readonly volumes: VolumeBrowser;

  constructor(options: RunnerServicesOptions = {}) {
    this.portManager = options.portManager || defaultPortManager;
    const envMode = process.env.RUNNER_DB_MODE as RunnerServicesOptions["mode"] | undefined;
    this.mode = options.mode || (process.env.RUNNER_DRIVER === "mock" ? "mock" : envMode && ["auto", "docker", "native", "mock"].includes(envMode) ? envMode : "auto");
    this.native = options.native || new NativeDatabaseManager();
    this.dbHost = options.dbHost || process.env.RUNNER_DB_HOST || "127.0.0.1";
    const dbRange = parsePortRange(process.env.RUNNER_DB_PORT_RANGE);
    this.dbPortManager = options.dbPortManager || (dbRange ? new PortManager({ rangeStart: dbRange.start, rangeEnd: dbRange.end }) : this.portManager);
    this.terminalIdleMs = options.terminalIdleMs ?? 10 * 60 * 1000;
    this.workspaceRoot = options.workspaceRoot || path.join(process.cwd(), ".runner_workspace");
    this.volumes = options.volumes || new VolumeBrowser();
  }

  /** Returns true when the request was handled by this module. */
  public async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    body: string,
    verify: SignatureVerifier
  ): Promise<boolean> {
    const method = (req.method || "GET").toUpperCase();
    const isDb = pathname === "/api/databases" || pathname.startsWith("/api/databases/");
    const isTerm = pathname === "/api/terminals" || pathname.startsWith("/api/terminals/");
    const isVol = pathname === "/api/volumes" || pathname.startsWith("/api/volumes/");
    const isHost = pathname === "/api/host/disk";
    if (!isDb && !isTerm && !isVol && !isHost) return false;

    const signature = req.headers["x-syncbay-signature"] as string | undefined;
    const timestamp = req.headers["x-syncbay-timestamp"] as string | undefined;
    // Canonical payload: POST = raw body; GET/DELETE = pathname + query string (empty for most routes).
    const url = new URL(req.url || "/", "http://runner.invalid");
    const signedPayload = method === "POST" ? body : `${pathname}${url.search}`;
    if (!verify(signedPayload, signature, timestamp)) {
      sendJson(res, 401, { error: "Unauthorized: Invalid or missing HMAC signature" });
      return true;
    }

    let segments: string[];
    try {
      segments = pathname.split("/").filter(Boolean).slice(2).map((part) => decodeURIComponent(part));
    } catch {
      // A malformed %-escape would otherwise throw outside the handler and stop the daemon.
      sendJson(res, 400, { error: "Malformed path", code: "BAD_PATH" });
      return true;
    }
    const [id, action] = segments;

    try {
      if (isHost) {
        if (method === "GET") return sendJson(res, 200, hostDiskBytes(this.workspaceRoot)), true;
        sendJson(res, 404, { error: "Unknown host route", code: "UNKNOWN_ROUTE", path: pathname });
        return true;
      } else if (isVol) {
        if (method === "GET" && segments.length === 2 && ["stat", "files", "file"].includes(action)) {
          return await this.volumeRoute(res, id, action, url.searchParams.get("path")), true;
        }
        // Always answer with a `code`: the control plane reads a 404 *without* one as a runner
        // that predates these routes ("runner needs updating").
        sendJson(res, 404, { error: "Unknown volume route", code: "UNKNOWN_ROUTE", path: pathname });
        return true;
      } else if (isDb) {
        await this.recoverDockerDatabases();
        if (method === "POST" && segments.length === 0) return await this.createDatabase(res, body), true;
        if (method === "DELETE" && segments.length === 1) return await this.deleteDatabase(res, id), true;
        if (method === "GET" && segments.length === 2 && action === "health") return await this.databaseHealth(res, id), true;
        if (method === "POST" && segments.length === 2 && action === "backup") return await this.backupDatabase(res, id, body), true;
        if (method === "POST" && segments.length === 2 && action === "restore") return await this.restoreDatabase(res, id, body), true;
        if (method === "POST" && segments.length === 2 && action === "query") return await this.queryDatabase(res, id, body), true;
      } else {
        if (method === "POST" && segments.length === 0) return await this.createTerminal(res, body), true;
        if (method === "POST" && action === "input") return this.terminalInput(res, id, body), true;
        if (method === "GET" && action === "stream") return this.streamTerminal(req, res, id), true;
        if (method === "DELETE" && segments.length === 1) return this.closeTerminal(res, id), true;
      }
    } catch (err: any) {
      sendJson(res, 500, { error: err?.message || "Internal runner error", code: "RUNNER_ERROR" });
      return true;
    }

    sendJson(res, 404, { error: "Route not found", path: pathname });
    return true;
  }

  /** True when `port` is the host port of a managed database on this runner (never proxied). */
  public isDatabasePort(port: number): boolean {
    for (const db of this.databases.values()) if (db.port === port) return true;
    return false;
  }

  public shutdown(): void {
    for (const session of this.terminals.values()) {
      this.killTerminal(session);
    }
    this.terminals.clear();
  }

  // ─── Capability probes ─────────────────────────────────────────────────────

  private useDocker(): Promise<boolean> {
    if (this.mode === "mock" || this.mode === "native") return Promise.resolve(false);
    if (this.mode === "docker") return Promise.resolve(true);
    if (!this.dockerProbe) {
      this.dockerProbe = run("docker", ["info", "--format", "{{.ServerVersion}}"], undefined, 5000).then((r) => r.code === 0);
    }
    return this.dockerProbe;
  }

  private hasScript(): Promise<boolean> {
    if (!this.scriptProbe) {
      this.scriptProbe = run(PTY_WRAPPER, ["--version"], undefined, 3000).then((r) => r.code === 0);
    }
    return this.scriptProbe;
  }

  // ─── Managed databases ────────────────────────────────────────────────────

  /** Backend for a new database of this provider. */
  private async backendFor(provider: ManagedDbProvider): Promise<DbBackend | null> {
    if (this.mode === "mock") return "mock";
    if (await this.useDocker()) return "docker";
    if (provider === "MYSQL") return null;
    if (this.mode === "native" || this.mode === "auto") {
      if (this.native.availableProviders().includes(provider)) return "native";
      return this.mode === "native" ? null : "mock";
    }
    return null;
  }

  /** Gateway address of Docker's default bridge: where a container reaches ports published on this host. */
  private dockerBridgeGateway(): Promise<string | null> {
    if (!this.bridgeGateway) {
      this.bridgeGateway = run("docker", ["network", "inspect", "bridge", "-f", "{{(index .IPAM.Config 0).Gateway}}"], undefined, 5000).then((r) => {
        const ip = r.stdout.trim();
        return r.code === 0 && /^[0-9a-f.:]+$/i.test(ip) ? ip : null;
      });
    }
    return this.bridgeGateway;
  }

  /**
   * Rebuilds the registry of Docker databases after a daemon restart: the containers (labelled
   * `syncbay.managed-db`) keep running, and their port and password are read back from Docker.
   */
  private recoverDockerDatabases(): Promise<void> {
    if (!this.recovery) {
      this.recovery = (async () => {
        if (!(await this.useDocker())) return;
        const list = await run("docker", ["ps", "-a", "--filter", "label=syncbay.managed-db", "--format", "{{.Names}}"], undefined, 10000);
        if (list.code !== 0) return;
        for (const name of list.stdout.split("\n").map((n) => n.trim()).filter(Boolean)) {
          const inspect = await run("docker", ["inspect", name], undefined, 10000);
          if (inspect.code !== 0) continue;
          try {
            const info = JSON.parse(inspect.stdout)[0];
            const id = String(info.Config?.Labels?.["syncbay.managed-db"] || "").toLowerCase();
            if (!id || this.databases.has(id)) continue;
            const image = String(info.Config?.Image || "");
            const provider: ManagedDbProvider = providerFromImage(image);
            const bindings = Object.values(info.HostConfig?.PortBindings || {}) as Array<Array<{ HostPort?: string }> | null>;
            const port = Number(bindings[0]?.[0]?.HostPort);
            const envList: string[] = info.Config?.Env || [];
            const passwordKey = provider === "POSTGRES" ? "POSTGRES_PASSWORD" : provider === "MYSQL" ? "MYSQL_ROOT_PASSWORD" : "REDIS_PASSWORD";
            const password = envList.find((e) => e.startsWith(`${passwordKey}=`))?.slice(passwordKey.length + 1);
            if (!Number.isInteger(port) || port <= 0 || !password) continue;
            const encoded = encodeURIComponent(password);
            const host = this.dbHost;
            this.databases.set(id, {
              id,
              provider,
              containerName: name,
              containerId: String(info.Id || name).slice(0, 12),
              host,
              port,
              connectionUrl:
                provider === "POSTGRES"
                  ? `postgresql://postgres:${encoded}@${host}:${port}/main`
                  : provider === "MYSQL"
                  ? `mysql://root:${encoded}@${host}:${port}/main`
                  : `redis://default:${encoded}@${host}:${port}`,
              backend: "docker",
              createdAt: String(info.Created || new Date().toISOString()),
            });
            try {
              this.dbPortManager.reservePortSync(port, `db:${id}`);
            } catch {
              // Outside the configured range or already reserved: the socket check still protects it.
            }
          } catch {
            // Unreadable inspect output: leave this container to the name-based health/delete paths.
          }
        }
      })();
    }
    return this.recovery;
  }

  /**
   * Points database URLs in a service's environment at the address the database answers on from
   * this host. `runtime` says whether the app will run in a Docker container or as a host process.
   *
   * Docker databases publish their host port on 127.0.0.1 only, so a container cannot reach them
   * through the bridge gateway. When the control plane authorises specific databases for this
   * service (`databaseIds`, the databases in the service's environment), each authorised database
   * container is connected to the service's isolated network (`syncbay-svc-<serviceId>`) and its
   * URL is rewritten to `<db-container>:<container-port>` — reachable from that service's
   * containers only, never from other tenants or the public internet. Databases the control
   * plane did not authorise for this service are not connected and not rewritten. Without
   * `databaseIds` (older control plane) the legacy bridge-gateway rewrite is kept for native
   * databases and pre-loopback containers.
   */
  public async rewriteEnv(
    env: Record<string, string>,
    runtime: "docker" | "process",
    opts?: { serviceId?: string; databaseIds?: string[] }
  ): Promise<{ env: Record<string, string>; notes: string[] }> {
    await this.recoverDockerDatabases().catch(() => null);
    const records = [...this.databases.values()].filter((r) => r.backend !== "mock");
    if (records.length === 0) return { env, notes: [] };
    const override = process.env.RUNNER_DB_INTERNAL_HOST?.trim();
    // An older daemon (or a changed RUNNER_DB_HOST) may have issued URLs with another host.
    const publicHosts = new Set([this.dbHost, ...records.map((r) => r.host)]);
    const targets: DatabaseTarget[] = [];
    const notes: string[] = [];

    const authorised = Array.isArray(opts?.databaseIds)
      ? new Set(opts.databaseIds.map((id) => String(id).toLowerCase()))
      : null;
    const serviceId = typeof opts?.serviceId === "string" && SAFE_ID.test(opts.serviceId) ? opts.serviceId : null;

    if (runtime === "docker" && authorised && serviceId && !override) {
      const netName = `syncbay-svc-${serviceId}`;
      let networkReady: boolean | null = null;
      for (const record of records) {
        if (!authorised.has(record.id.toLowerCase())) continue;
        if (record.backend === "docker") {
          if (networkReady === null) {
            const created = await run("docker", ["network", "create", "--driver", "bridge", netName], undefined, 10000);
            networkReady = created.code === 0 || /already exists/i.test(created.stderr);
          }
          if (!networkReady) continue;
          const connected = await run("docker", ["network", "connect", netName, record.containerName], undefined, 10000);
          if (connected.code !== 0 && !/already exists|already connected/i.test(connected.stderr)) {
            notes.push(`Database ${record.id}: could not join service network ${netName} (${connected.stderr.trim().slice(0, 200)})`);
            continue;
          }
          for (const publicHost of publicHosts) {
            targets.push({ publicHost, port: record.port, internalHost: record.containerName, internalPort: internalPortForProvider(record.provider) });
          }
        } else {
          // Native database process: reachable from a container only via the bridge gateway
          // (and only when it listens beyond loopback — operator's RUNNER_DB_LISTEN choice).
          const gateway = await this.dockerBridgeGateway();
          if (gateway) for (const publicHost of publicHosts) targets.push({ publicHost, port: record.port, internalHost: gateway });
        }
      }
    } else {
      const gateway = runtime === "docker" ? await this.dockerBridgeGateway() : null;
      const internalHost = override || (runtime === "docker" ? gateway : "127.0.0.1");
      if (!internalHost) return { env, notes };
      const scoped = authorised ? records.filter((r) => authorised.has(r.id.toLowerCase())) : records;
      for (const record of scoped) {
        for (const publicHost of publicHosts) targets.push({ publicHost, port: record.port, internalHost });
      }
    }

    if (targets.length === 0) return { env, notes };
    const result = rewriteDatabaseUrls(env, targets);
    if (result.rewritten.length) {
      notes.push(
        `Database on this runner: ${result.rewritten.join(", ")} now use${result.rewritten.length === 1 ? "s" : ""} the private service-network address`
      );
    }
    return { env: result.env, notes };
  }

  private async createDatabase(res: http.ServerResponse, body: string): Promise<void> {
    const params = parseJson(body);
    if (!params) return sendJson(res, 400, { error: "Invalid JSON body" });

    const provider = String(params.provider || "POSTGRES").toUpperCase();
    if (provider !== "POSTGRES" && provider !== "REDIS" && provider !== "MYSQL") {
      return sendJson(res, 400, { error: `Unsupported provider: ${provider}. Supported: POSTGRES, REDIS, MYSQL` });
    }
    const extensions: string[] = Array.isArray(params.extensions) ? [...new Set(params.extensions.map((e: unknown) => String(e)))] : [];
    const engine = typeof params.engine === "string" && params.engine ? params.engine : undefined;
    const optionError = validateDatabaseOptions({ provider, extensions, engine });
    if (optionError) return sendJson(res, 400, { error: optionError });
    const id = typeof params.id === "string" && SAFE_ID.test(params.id) ? params.id.toLowerCase() : `db${crypto.randomBytes(6).toString("hex")}`;

    const existing = this.databases.get(id);
    if (existing) return sendJson(res, 200, this.publicRecord(existing));

    const backend = await this.backendFor(provider);
    if (!backend) {
      return sendJson(res, 501, {
        error: provider === "MYSQL" ? "MySQL provisioning requires Docker on the runner" : `No Docker and no native ${provider} binaries on this runner`,
      });
    }

    const password = crypto.randomBytes(18).toString("base64url");
    const containerName = `syncbay-db-${id}`;
    const port = await this.dbPortManager.allocatePort(`db:${id}`);
    const host = this.dbHost;
    let containerId = `mock-${crypto.randomBytes(6).toString("hex")}`;

    if (backend === "docker") {
      const env = { ...process.env, SB_DB_PASSWORD: password, POSTGRES_PASSWORD: password, REDIS_PASSWORD: password, MYSQL_ROOT_PASSWORD: password };
      const common = ["run", "-d", "--name", containerName, "--label", `syncbay.managed-db=${id}`, "--restart", "unless-stopped", ...databaseContainerCapArgs()];
      const image = databaseImageFor({ provider, extensions, engine });
      const serverBinary = engine === "valkey" ? "valkey-server" : "redis-server";
      const args =
        provider === "POSTGRES"
          ? [...common, "-e", "POSTGRES_PASSWORD", "-e", "POSTGRES_USER=postgres", "-e", "POSTGRES_DB=main",
             "-p", `127.0.0.1:${port}:5432`, "-v", `${containerName}-data:/var/lib/postgresql/data`, image]
          : provider === "MYSQL"
          ? [...common, "-e", "MYSQL_ROOT_PASSWORD", "-e", "MYSQL_DATABASE=main",
             "-p", `127.0.0.1:${port}:3306`, "-v", `${containerName}-data:/var/lib/mysql`, image]
          : [...common, "-e", "REDIS_PASSWORD", "-p", `127.0.0.1:${port}:6379`, "-v", `${containerName}-data:/data`, image,
             "sh", "-c", `exec ${serverBinary} --appendonly yes --requirepass "$REDIS_PASSWORD"`];
      // Passwords travel via the docker client's environment (`-e NAME` without value), never argv.
      const result = await run("docker", args, env, 300000);
      if (result.code !== 0) {
        this.dbPortManager.releasePort(port);
        return sendJson(res, 500, { error: `docker run failed: ${result.stderr.trim().slice(0, 500)}` });
      }
      containerId = result.stdout.trim().split("\n").pop()!.slice(0, 12) || containerName;
      // Attach the DB to the service's isolated network so only that service's containers can reach it.
      const serviceId = typeof params.serviceId === "string" && params.serviceId ? params.serviceId : null;
      if (serviceId) {
        const netName = `syncbay-svc-${serviceId}`;
        await run("docker", ["network", "create", "--driver", "bridge", netName], undefined, 10000).catch(() => null);
        await run("docker", ["network", "connect", netName, containerName], undefined, 10000).catch(() => null);
      }
      if (provider === "POSTGRES" && extensions.length) {
        const installed = await this.installDockerExtensions(containerName, extensions);
        if (!installed.ok) {
          await run("docker", ["rm", "-f", containerName], undefined, 60000);
          await run("docker", ["volume", "rm", "-f", `${containerName}-data`], undefined, 60000);
          this.dbPortManager.releasePort(port);
          return sendJson(res, 500, { error: installed.error });
        }
      }
    } else if (backend === "native") {
      const listen = process.env.RUNNER_DB_LISTEN || (/^(127\.|localhost$)/.test(host) ? "127.0.0.1" : "*");
      try {
        await this.native.provision({ id, provider: provider as "POSTGRES" | "REDIS", port, host, listen, password, extensions });
      } catch (err: any) {
        this.dbPortManager.releaseServicePort(`db:${id}`);
        await this.native.destroy(id).catch(() => null);
        return sendJson(res, 500, { error: `native provisioning failed: ${String(err?.message || err).slice(0, 600)}` });
      }
      containerId = `native-${id}`;
    }

    const encoded = encodeURIComponent(password);
    const connectionUrl =
      provider === "POSTGRES"
        ? `postgresql://postgres:${encoded}@${host}:${port}/main`
        : provider === "MYSQL"
        ? `mysql://root:${encoded}@${host}:${port}/main`
        : `redis://default:${encoded}@${host}:${port}`;

    // ── Read-only role (Postgres only) ─────────────────────────────────────────
    // For native: re-read meta.json which was written by provision() and already contains
    // readonlyConnectionUrl. For Docker: create the role now (non-fatal if it fails).
    let readonlyConnectionUrl: string | undefined;
    if (provider === "POSTGRES") {
      if (backend === "native") {
        readonlyConnectionUrl = this.native.readMeta(id)?.readonlyConnectionUrl;
      } else if (backend === "docker") {
        const roPass = await this.installDockerReadonlyRole(containerName);
        if (roPass) {
          readonlyConnectionUrl = `postgresql://postgres_ro:${encodeURIComponent(roPass)}@${host}:${port}/main`;
        }
      }
    }

    const record: ManagedDbRecord = {
      id,
      provider,
      extensions,
      containerName,
      containerId,
      host,
      port,
      connectionUrl,
      ...(readonlyConnectionUrl ? { readonlyConnectionUrl } : {}),
      backend,
      createdAt: new Date().toISOString(),
    };
    this.databases.set(id, record);
    sendJson(res, 201, this.publicRecord(record));
  }

  /**
   * Waits for a fresh Postgres container to accept TCP connections (the image's init phase runs a
   * socket-only server first, so `-h 127.0.0.1` only answers once the real server is up), then
   * runs CREATE EXTENSION for each requested extension.
   */
  private async installDockerExtensions(containerName: string, extensions: string[]): Promise<{ ok: true } | { ok: false; error: string }> {
    const timeoutMs = Number(process.env.RUNNER_DB_READY_TIMEOUT_MS) || 120000;
    const deadline = Date.now() + timeoutMs;
    const sql = extensions.map((e) => `CREATE EXTENSION IF NOT EXISTS "${e.replace(/"/g, "")}";`).join(" ");
    let last = "";
    while (Date.now() < deadline) {
      const r = await run(
        "docker",
        ["exec", containerName, "psql", "-h", "127.0.0.1", "-U", "postgres", "-d", "main", "-v", "ON_ERROR_STOP=1", "-qAtc", sql],
        undefined,
        20000
      );
      if (r.code === 0) return { ok: true };
      last = (r.stderr || r.stdout).trim();
      // A missing extension will not appear by waiting.
      if (/could not open extension control file|extension .* is not available/i.test(last)) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return { ok: false, error: `CREATE EXTENSION ${extensions.join(", ")} failed: ${last.slice(0, 400) || "database did not become ready"}` };
  }

  /**
   * Creates a read-only Postgres role (postgres_ro) inside a running Docker container.
   * Returns the generated password on success, or null on failure (non-fatal).
   */
  private async installDockerReadonlyRole(containerName: string): Promise<string | null> {
    const roPass = crypto.randomBytes(18).toString("base64url");
    // Password is base64url: only [A-Za-z0-9\-_], no SQL special chars or single quotes.
    const sql = [
      `DO $sb$ BEGIN`,
      `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres_ro') THEN`,
      `    CREATE USER postgres_ro WITH PASSWORD '${roPass}';`,
      `  ELSE`,
      `    ALTER USER postgres_ro WITH PASSWORD '${roPass}';`,
      `  END IF;`,
      `END $sb$;`,
      `GRANT CONNECT ON DATABASE main TO postgres_ro;`,
      `GRANT USAGE ON SCHEMA public TO postgres_ro;`,
      `GRANT SELECT ON ALL TABLES IN SCHEMA public TO postgres_ro;`,
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO postgres_ro;`,
    ].join(" ");
    const timeoutMs = Number(process.env.RUNNER_DB_READY_TIMEOUT_MS) || 120000;
    const deadline = Date.now() + timeoutMs;
    let last = "";
    while (Date.now() < deadline) {
      const r = await run(
        "docker",
        ["exec", containerName, "psql", "-h", "127.0.0.1", "-U", "postgres", "-d", "main", "-v", "ON_ERROR_STOP=1", "-qAtc", sql],
        undefined,
        20000
      );
      if (r.code === 0) return roPass;
      last = (r.stderr || r.stdout).trim();
      // If the error is not "server not ready yet", stop retrying.
      if (!/could not connect|connection refused|starting up|starting\.\.\./i.test(last)) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    // Non-fatal: log and return null so provisioning continues with the main URL only.
    console.warn(`[runner] installDockerReadonlyRole(${containerName}): ${last.slice(0, 200)}`);
    return null;
  }

  /** In-memory record, or a native instance recovered from its meta.json after a restart. */
  private findRecord(id: string): ManagedDbRecord | undefined {
    const record = this.databases.get(id);
    if (record) return record;
    const meta = this.native.readMeta(id);
    if (!meta) return undefined;
    const recovered: ManagedDbRecord = {
      id,
      provider: meta.provider,
      containerName: `syncbay-db-${id}`,
      containerId: `native-${id}`,
      host: meta.host,
      port: meta.port,
      connectionUrl: meta.connectionUrl,
      ...(meta.readonlyConnectionUrl ? { readonlyConnectionUrl: meta.readonlyConnectionUrl } : {}),
      backend: "native",
      createdAt: meta.createdAt,
    };
    this.databases.set(id, recovered);
    return recovered;
  }

  private publicRecord(record: ManagedDbRecord) {
    return {
      id: record.id,
      provider: record.provider,
      extensions: record.extensions || [],
      connectionUrl: record.connectionUrl,
      readonlyConnectionUrl: record.readonlyConnectionUrl,
      host: record.host,
      port: record.port,
      containerId: record.containerId,
      containerName: record.containerName,
      mode: record.backend,
    };
  }

  private async backupDatabase(res: http.ServerResponse, rawId: string, body: string): Promise<void> {
    if (!SAFE_ID.test(rawId)) return sendJson(res, 400, { error: "Invalid database id" });
    const id = rawId.toLowerCase();
    const record = this.findRecord(id);
    if (!record || record.provider !== "POSTGRES") return sendJson(res, 400, { error: "Only active Postgres databases can be backed up" });

    const params = parseJson(body);
    const presignedUrl = typeof params?.presignedUrl === "string" ? params.presignedUrl : null;
    if (!presignedUrl || !/^https:\/\//.test(presignedUrl)) return sendJson(res, 400, { error: "presignedUrl (https) required" });

    const containerName = record.containerName || `syncbay-db-${id}`;
    if (!SAFE_ID.test(containerName)) return sendJson(res, 400, { error: "Invalid container name" });
    // Pass presignedUrl via environment variable — never interpolate URLs into shell strings
    const backup = databasePipelineCommand(
      "docker exec \"$CONTAINER\" pg_dump -U postgres main | gzip | curl --proto =https --max-redirs 0 -fsS -T - -X PUT -H 'Content-Type: application/gzip' \"$UPLOAD_URL\""
    );
    const result = await run(
      backup.cmd,
      backup.args,
      { ...process.env, CONTAINER: containerName, UPLOAD_URL: presignedUrl },
      300_000
    );
    if (result.code !== 0) {
      return sendJson(res, 500, { error: `pg_dump failed: ${result.stderr.trim().slice(0, 300)}` });
    }
    sendJson(res, 200, { id, backed_up: true });
  }


  private async restoreDatabase(res: http.ServerResponse, rawId: string, body: string): Promise<void> {
    if (!SAFE_ID.test(rawId)) return sendJson(res, 400, { error: "Invalid database id" });
    const id = rawId.toLowerCase();
    const record = this.findRecord(id);
    if (!record || record.provider !== "POSTGRES" || record.backend !== "docker")
      return sendJson(res, 400, { error: "Only Docker-backed Postgres databases can be restored via the runner" });
    const params = parseJson(body);
    const presignedUrl = typeof params?.presignedUrl === "string" ? params.presignedUrl : null;
    if (!presignedUrl || !/^https:\/\//.test(presignedUrl)) return sendJson(res, 400, { error: "presignedUrl (https) required" });
    if (params?.confirmEmpty !== true) return sendJson(res, 400, { error: "confirmEmpty:true required — restore only into an empty target" });
    const format = params?.format === "plain" ? "plain" : "gzip";
    const containerName = record.containerName || `syncbay-db-${id}`;
    if (!SAFE_ID.test(containerName)) return sendJson(res, 400, { error: "Invalid container name" });
    // Empty-target guard: refuse if public schema already has tables.
    const guard = await run("docker", ["exec", containerName, "psql", "-U", "postgres", "-d", "main", "-tAc",
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'"], undefined, 15000);
    if (guard.code !== 0) return sendJson(res, 500, { error: `Empty-target check failed: ${guard.stderr.trim().slice(0, 300)}` });
    const existing = Number.parseInt(guard.stdout.trim(), 10);
    if (!Number.isFinite(existing) || existing > 0)
      return sendJson(res, 409, { error: `Target is not empty (${existing} public tables); restore refused` });
    // Presigned URL via env only, never argv/shell interpolation. ON_ERROR_STOP: first error aborts.
    const pipe = format === "gzip"
      ? 'curl --proto =https --max-redirs 0 -fsS "$DOWNLOAD_URL" | gunzip -c | docker exec -i "$CONTAINER" psql -U postgres -d main -v ON_ERROR_STOP=1 -q'
      : 'curl --proto =https --max-redirs 0 -fsS "$DOWNLOAD_URL" | docker exec -i "$CONTAINER" psql -U postgres -d main -v ON_ERROR_STOP=1 -q';
    const restore = databasePipelineCommand(pipe);
    const result = await run(restore.cmd, restore.args,
      { ...process.env, CONTAINER: containerName, DOWNLOAD_URL: presignedUrl }, 600_000);
    if (result.code !== 0)
      return sendJson(res, 500, { error: `Restore failed: ${(result.stderr || result.stdout).trim().slice(0, 500)}` });
    sendJson(res, 200, { id, restored: true });
  }

  private async queryDatabase(res: http.ServerResponse, rawId: string, body: string): Promise<void> {
    if (!SAFE_ID.test(rawId)) return sendJson(res, 400, { error: "Invalid database id" });
    const id = rawId.toLowerCase();
    const record = this.findRecord(id);
    if (!record || record.provider !== "POSTGRES" || record.backend !== "docker")
      return sendJson(res, 400, { error: "Only Docker-backed Postgres databases can be queried via the runner" });
    const params = parseJson(body);
    const sql = typeof params?.sql === "string" ? params.sql.trim() : "";
    if (!sql || sql.length > 200_000) return sendJson(res, 400, { error: "sql required (max 200000 chars)" });
    const mode = params?.mode === "write" ? "write" : "read";
    const multi = params?.multiStatement === true;
    if (mode === "read" && !isReadOnlySql(sql)) return sendJson(res, 400, { error: "Read mode runs SELECT/WITH/VALUES/TABLE/SHOW/EXPLAIN only" });
    if (!multi && sql.replace(/;\s*$/, "").includes(";"))
      return sendJson(res, 400, { error: "Runner query accepts a single statement" });
    const timeoutMs = Math.min(Math.max(Number(params?.timeoutMs) || 10000, 100), 30000);
    const rowLimit = Math.min(Math.max(Number(params?.rowLimit) || 1000, 1), 1000);
    const containerName = record.containerName || `syncbay-db-${id}`;
    if (!SAFE_ID.test(containerName)) return sendJson(res, 400, { error: "Invalid container name" });
    const script = [
      "\\set ON_ERROR_STOP on",
      mode === "read" ? "BEGIN TRANSACTION READ ONLY;" : "BEGIN;",
      `SET LOCAL statement_timeout = ${Math.floor(timeoutMs)};`,
      ...(mode === "read" ? ["SET LOCAL ROLE pg_read_all_data;"] : []),
      sql.replace(/;\s*$/, "") + ";",
      mode === "read" ? "ROLLBACK;" : "COMMIT;",
      "",
    ].join("\n");
    const started = Date.now();
    const result = await runWithInput("docker",
      ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "main", "-X", "-q", "--csv", "-P", "footer=off"],
      script, timeoutMs + 15000);
    if (result.code !== 0)
      return sendJson(res, 400, { error: (result.stderr || "Query failed").trim().slice(0, 500) });
    const parsed = parseCsv(result.stdout.trim());
    const header = parsed.length ? parsed[0] : [];
    const dataRows = parsed.slice(1);
    const truncated = dataRows.length > rowLimit;
    const rows = dataRows.slice(0, rowLimit).map((r) => {
      const obj: Record<string, string> = {};
      header.forEach((h, i) => { obj[h] = r[i] ?? ""; });
      return obj;
    });
    sendJson(res, 200, {
      columns: header.map((name) => ({ name, type: "text" })),
      rows, rowCount: Math.min(dataRows.length, rowLimit),
      durationMs: Date.now() - started, truncated,
    });
  }

  private async deleteDatabase(res: http.ServerResponse, rawId: string): Promise<void> {
    if (!SAFE_ID.test(rawId)) return sendJson(res, 400, { error: "Invalid database id" });
    const id = rawId.toLowerCase();
    const record = this.findRecord(id);
    const containerName = record?.containerName || `syncbay-db-${id}`;

    if (record?.backend === "native") {
      await this.native.destroy(id);
    } else if (record ? record.backend === "docker" : await this.useDocker()) {
      const removed = await run("docker", ["rm", "-f", containerName], undefined, 60000);
      if (removed.code !== 0 && !/no such container/i.test(removed.stderr)) {
        return sendJson(res, 500, { error: `Container teardown failed: ${removed.stderr.trim().slice(0, 500)}` });
      }
      const volume = await run("docker", ["volume", "rm", "-f", `${containerName}-data`], undefined, 60000);
      if (volume.code !== 0 && !/no such volume/i.test(volume.stderr)) {
        return sendJson(res, 500, { error: `Volume teardown failed: ${volume.stderr.trim().slice(0, 500)}` });
      }
    }
    this.dbPortManager.releaseServicePort(`db:${id}`);
    this.databases.delete(id);
    sendJson(res, 200, { id, deleted: true, existed: Boolean(record) });
  }

  private async databaseHealth(res: http.ServerResponse, rawId: string): Promise<void> {
    if (!SAFE_ID.test(rawId)) return sendJson(res, 400, { error: "Invalid database id" });
    const id = rawId.toLowerCase();
    const record = this.findRecord(id);
    const startedAt = Date.now();

    if (record?.backend === "mock" || (!record && !(await this.useDocker()))) {
      if (!record && this.mode !== "mock") return sendJson(res, 404, { id, healthy: false, status: "missing" });
      return sendJson(res, 200, { id, healthy: true, status: "healthy", mode: "mock", latencyMs: 0 });
    }

    if (record?.backend === "native") {
      const meta = this.native.readMeta(id);
      if (!meta) return sendJson(res, 404, { id, healthy: false, status: "missing" });
      const probe = await this.native.health(meta);
      return sendJson(res, 200, {
        id,
        healthy: probe.healthy,
        status: probe.healthy ? "healthy" : "unhealthy",
        mode: "native",
        latencyMs: Date.now() - startedAt,
        output: probe.output.slice(0, 300),
      });
    }

    const containerName = record?.containerName || `syncbay-db-${id}`;
    let provider = record?.provider;
    if (!provider) {
      const inspect = await run("docker", ["inspect", "-f", "{{.Config.Image}}", containerName], undefined, 10000);
      if (inspect.code !== 0) return sendJson(res, 404, { id, healthy: false, status: "missing" });
      provider = providerFromImage(inspect.stdout);
    }

    const probe =
      provider === "POSTGRES"
        ? await run("docker", ["exec", containerName, "pg_isready", "-U", "postgres", "-d", "main"], undefined, 10000)
        : provider === "MYSQL"
        ? await run("docker", ["exec", containerName, "sh", "-c", 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqladmin ping -uroot -h127.0.0.1 --silent'], undefined, 10000)
        : await run("docker", ["exec", containerName, "sh", "-c", 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning ping'], undefined, 10000);
    const healthy =
      probe.code === 0 && (provider === "POSTGRES" || (provider === "MYSQL" ? /alive/.test(probe.stdout) : probe.stdout.includes("PONG")));

    sendJson(res, 200, {
      id,
      healthy,
      status: healthy ? "healthy" : "unhealthy",
      mode: "docker",
      latencyMs: Date.now() - startedAt,
      output: (probe.stdout || probe.stderr).trim().slice(0, 300),
    });
  }

  // ─── Volumes (read-only Data view) ─────────────────────────────────────────

  private async volumeRoute(res: http.ServerResponse, id: string, action: string, rawPath: string | null): Promise<void> {
    try {
      if (action === "stat") return sendJson(res, 200, await this.volumes.stat(id));
      if (action === "files") return sendJson(res, 200, { id, ...(await this.volumes.list(id, rawPath ?? "")) });
      return sendJson(res, 200, { id, ...(await this.volumes.read(id, rawPath ?? "")) });
    } catch (err) {
      if (err instanceof VolumeAccessError) return sendJson(res, err.status, { error: err.message, code: err.code });
      throw err;
    }
  }

  // ─── Terminal sessions ────────────────────────────────────────────────────

  private async createTerminal(res: http.ServerResponse, body: string): Promise<void> {
    const params = parseJson(body);
    if (!params) return sendJson(res, 400, { error: "Invalid JSON body" });

    const containerId = typeof params.containerId === "string" ? params.containerId : "";
    const jobId = typeof params.jobId === "string" && SAFE_ID.test(params.jobId) ? params.jobId : "";
    const usePty = await this.hasScript();
    const inContainer =
      Boolean(containerId) && SAFE_ID.test(containerId) && !/^(proc_|mock|sim)/.test(containerId) && (await this.useDocker());

    let cwd = process.cwd();
    const jobDir = jobId ? path.join(this.workspaceRoot, jobId) : "";
    if (jobDir && fs.existsSync(jobDir)) cwd = jobDir;
    else if (fs.existsSync(this.workspaceRoot)) cwd = this.workspaceRoot;

    // Only native deployments with an existing workspace may open a host shell.
    // Missing containers must not turn a container terminal into runner-host access.
    const isNativeDeployment = /^proc_/.test(containerId) && Boolean(jobDir && fs.existsSync(jobDir));
    if (!inContainer && this.mode !== "mock" && !isNativeDeployment) {
      return sendJson(res, 409, { error: "No deployed container or native workspace available for this terminal" });
    }

    const inner = inContainer
      ? `docker exec ${usePty ? "-it" : "-i"} ${containerId} sh`
      : usePty
      ? "sh"
      : "";

    // Minimal environment: never leak the runner's own secrets (RUNNER_SECRET, tokens) into the shell.
    const userEnv: Record<string, string> = {};
    if (params.env && typeof params.env === "object") {
      for (const [k, v] of Object.entries(params.env)) {
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !isRunnerSecretEnvName(k) && typeof v === "string") userEnv[k] = v;
      }
    }
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
      HOME: process.env.HOME || cwd,
      LANG: process.env.LANG || "C.UTF-8",
      TERM: "xterm-256color",
      PS1: "$ ",
      ...(inContainer ? {} : userEnv),
    };

    const proc = usePty
      ? spawn(PTY_WRAPPER, ["-qfc", inner, "/dev/null"], { cwd, env, stdio: ["pipe", "pipe", "pipe"] })
      : inContainer
      ? spawn("docker", ["exec", "-i", containerId, "sh", "-i"], { cwd, env, stdio: ["pipe", "pipe", "pipe"] })
      : spawn("sh", ["-i"], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });

    const session: TerminalSession = {
      id: `term_${crypto.randomUUID()}`,
      proc,
      pty: usePty,
      buffer: "",
      clients: new Set(),
      idleTimer: null,
      exited: false,
      exitCode: null,
    };
    this.terminals.set(session.id, session);

    const onData = (chunk: Buffer) => this.broadcast(session, chunk.toString("utf8"));
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.on("error", (err) => this.broadcast(session, `\r\n[runner] terminal error: ${err.message}\r\n`));
    proc.on("exit", (code) => {
      session.exited = true;
      session.exitCode = code;
      if (session.idleTimer) clearTimeout(session.idleTimer);
      for (const client of session.clients) {
        try {
          client.write(`data: ${JSON.stringify({ type: "exit", code })}\n\n`);
          client.end();
        } catch {}
      }
      session.clients.clear();
      setTimeout(() => this.terminals.delete(session.id), 30000).unref();
    });
    this.touch(session);

    sendJson(res, 201, {
      sessionId: session.id,
      mode: inContainer ? "container" : "process",
      pty: usePty,
      cwd,
      idleTimeoutMs: this.terminalIdleMs,
    });
  }

  private broadcast(session: TerminalSession, data: string): void {
    session.buffer = (session.buffer + data).slice(-MAX_BUFFER);
    const frame = `data: ${JSON.stringify({ type: "output", data })}\n\n`;
    for (const client of session.clients) {
      try {
        client.write(frame);
      } catch {}
    }
  }

  private touch(session: TerminalSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => {
      this.broadcast(session, `\r\n[runner] session closed after ${Math.round(this.terminalIdleMs / 60000)} min idle\r\n`);
      this.killTerminal(session);
    }, this.terminalIdleMs);
    session.idleTimer.unref();
  }

  private killTerminal(session: TerminalSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (!session.exited) {
      try {
        session.proc.kill("SIGTERM");
      } catch {}
    }
  }

  private terminalInput(res: http.ServerResponse, id: string, body: string): void {
    const session = this.terminals.get(id);
    if (!session) return sendJson(res, 404, { error: "Terminal session not found" });
    if (session.exited) return sendJson(res, 410, { error: "Terminal session has exited", exitCode: session.exitCode });
    const params = parseJson(body);
    const input = params && typeof params.input === "string" ? params.input : null;
    if (input === null) return sendJson(res, 400, { error: "Field 'input' (string) is required" });

    // Without a pty the shell does not echo, so echo here to keep the transcript readable.
    if (!session.pty) this.broadcast(session, input);
    session.proc.stdin?.write(input);
    this.touch(session);
    sendJson(res, 200, { ok: true });
  }

  private streamTerminal(req: http.IncomingMessage, res: http.ServerResponse, id: string): void {
    const session = this.terminals.get(id);
    if (!session) return sendJson(res, 404, { error: "Terminal session not found" });

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    res.write(`: connected\n\n`);
    if (session.buffer) res.write(`data: ${JSON.stringify({ type: "output", data: session.buffer })}\n\n`);
    if (session.exited) {
      res.write(`data: ${JSON.stringify({ type: "exit", code: session.exitCode })}\n\n`);
      res.end();
      return;
    }

    session.clients.add(res);
    const heartbeat = setInterval(() => {
      try {
        res.write(`: ping\n\n`);
      } catch {}
    }, 15000);
    heartbeat.unref();
    req.on("close", () => {
      clearInterval(heartbeat);
      session.clients.delete(res);
    });
  }

  private closeTerminal(res: http.ServerResponse, id: string): void {
    const session = this.terminals.get(id);
    if (!session) return sendJson(res, 404, { error: "Terminal session not found" });
    this.killTerminal(session);
    this.terminals.delete(id);
    sendJson(res, 200, { sessionId: id, closed: true });
  }
}
