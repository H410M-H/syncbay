/**
 * Syncbay Runner Agent — Automated Build & Container Pipeline
 *
 * Implements end-to-end execution lifecycle:
 * 1. Git clone & workspace checkout
 * 2. Build detection (Dockerfile → Syncbay stack template → Nixpacks → native process)
 * 3. Container compilation & image tagging
 * 4. Dynamic port allocation & container launch
 * 5. Health probe verification
 */

import { execSync, spawn, type ChildProcess } from "node:child_process";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PortManager, defaultPortManager } from "./port-manager.ts";
import { ensureBuildx, withBuildToolHint } from "./build-hints.ts";
import { dockerBuildPrefix, ensureContainerBuilder, fallbackBuildCommand, isBuildKitWorkerClosed, isCacheExportUnsupported, recoverContainerBuilder } from "./buildx-builder.ts";
import { redactSecrets } from "./redact.ts";
import { stripRunnerSecretEnv } from "./runner-secrets.ts";
import { dockerVolumeFlags, prepareNativeVolumes, type VolumeMount } from "./volumes.ts";
import { COMMON_APP_PORTS, Semaphore, containerEnv, parseListeningPorts, pickNodeVersion, shq, tailText } from "./launch.ts";
import { containerHardeningFlags, imageRunsRootNginx, nativeExecutionAllowed } from "./container-hardening.ts";
import { buildAdmission, parsePrebuiltImageRef, verifyInspectedImage } from "./prebuilt-image.ts";
import { downloadAndExtract, validateTarballInput, type PrebuiltTarball } from "./prebuilt-tarball.ts";
import { clampReplicas, replicaContainerName } from "./replicas.ts";
import type { TierEnforcementMode } from "./tiers.ts";
import {
  BUILD_CA_FILE,
  GENERATED_DOCKERFILE,
  GENERATED_DOCKERIGNORE,
  detectStack,
  generateDockerfile,
  generateDockerignore,
  type DetectedStack,
  type StackFiles,
} from "./stacks/index.ts";


// ─── PIPELINE INTERFACES ─────────────────────────────────────────────────────

export interface PipelineCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface PipelineExecutor {
  /** `replaceEnv`: run with exactly `env` instead of the runner's environment plus `env` (customer code). */
  execute(
    command: string,
    options?: { cwd?: string; env?: NodeJS.ProcessEnv; replaceEnv?: boolean; onLog?: (line: string) => void; timeoutMs?: number; signal?: AbortSignal }
  ): Promise<PipelineCommandResult>;
  probeHealth(url: string, timeoutMs?: number): Promise<boolean>;
  fileExists(filePath: string): Promise<boolean>;
}

export interface PipelineOptions {
  jobId: string;
  deploymentId?: string;
  serviceId?: string;
  serviceName?: string;
  repoUrl?: string;
  branch?: string;
  commitSha?: string;
  rootDir?: string;
  buildCommand?: string;
  startCommand?: string;
  dockerfile?: string;
  /** Digest-pinned OCI image built outside the runner (repository@sha256:...). */
  prebuiltImage?: string;
  prebuiltTarball?: PrebuiltTarball;
  /** Prebuilt replica count 1-8; ignored for source builds / volume services. */
  replicas?: number;
  targetPort?: number;
  environmentVariables?: Record<string, string>;
  /** Managed databases the control plane authorises for this service (its environment's databases). */
  databaseIds?: string[];
  workDir?: string;
  portManager?: PortManager;
  executor?: PipelineExecutor;
  healthCheckPath?: string;
  /** Instance tier id (see tiers.ts); caps apply only under TIER_ENFORCEMENT=enforce. */
  instanceType?: string;
  tierEnforcement?: TierEnforcementMode;
  tierGrandfathered?: boolean;
  healthCheckTimeoutMs?: number;
  healthCheckIntervalMs?: number;
  cleanBuild?: boolean;
  /** Persistent volumes (Volume rows) mounted into the container or bound for native processes. */
  volumes?: VolumeMount[];
  /**
   * Adjusts the environment for where the app will run (a Docker container or a host process).
   * The daemon uses it to point database URLs at the address reachable from this host.
   */
  rewriteEnv?: (
    env: Record<string, string>,
    runtime: "docker" | "process",
    opts?: { serviceId?: string; databaseIds?: string[] }
  ) => Promise<{ env: Record<string, string>; notes: string[] }>;
  onLog?: (line: string) => void;
  /** Aborted when the deployment is superseded/cancelled: kills the build process tree. */
  signal?: AbortSignal;
}

/** How the image was built: the user's Dockerfile, a Syncbay stack template, or Nixpacks (also the native fallback). */
export type BuildStrategy = "dockerfile" | "template" | "nixpacks" | "prebuilt" | "prebuilt-tarball";

export interface PipelineResult {
  success: boolean;
  jobId: string;
  strategy: BuildStrategy;
  /** Detected stack, e.g. "python/FastAPI" (set whenever a stack was recognised). */
  stack?: string;
  containerId?: string;
  assignedPort?: number;
  /** Extra healthy replica host ports (primary is assignedPort). */
  replicaPorts?: number[];
  /** Port the app listens on inside its container (may differ from the requested one after auto-detection). */
  containerPort?: number;
  imageTag: string;
  logs: string[];
  durationMs: number;
  error?: string;
  /** 0 on success; otherwise the exit code of the failing step or crashed app process (1 if unknown). */
  exitCode: number;
  simulated?: boolean;
}

/** How an instance was started; lets the runner restart or revive it. */
type LaunchSpec = {
  kind: "process" | "docker";
  jobId: string;
  serviceId?: string;
  port: number;
  /** Shell command; for Docker it contains `{{PORT}}` in place of the host port. */
  runCmd: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  containerName?: string;
  healthPath: string;
};

/** Launch specs kept for restart/rollback (oldest evicted first). */
const MAX_LAUNCH_SPECS = 200;

/** Number of trailing stderr lines kept to explain a startup crash. */
const STARTUP_STDERR_LINES = 25;

/** Marks a workspace whose app is the runner's own starter (not a customer project). */
const STARTER_MARKER = ".syncbay-starter";

/** Build artifacts and caches removed by a clean rebuild (cleanBuild: true). */
const CLEAN_BUILD_PURGE_PATHS = ["node_modules", "dist", ".next", "build", "out", ".turbo", ".cache"];

function envInt(name: string, fallback: number, min = 1): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= min ? Math.floor(value) : fallback;
}

/** How long a new instance may take to answer HTTP before the deploy fails (default 120 s). */
const healthTimeoutMs = () => envInt("RUNNER_HEALTH_TIMEOUT_MS", 120_000, 1000);

/** Concurrent builds by host size: a 1 GiB free-tier micro builds one at a time, bigger hosts two. */
export function defaultConcurrentBuilds(totalMemBytes: number = os.totalmem()): number {
  return totalMemBytes <= 2.5 * 1024 ** 3 ? 1 : 2;
}

/** Image builds running at once; more would exhaust a small host's memory. */
const buildSlots = new Semaphore(envInt("RUNNER_MAX_CONCURRENT_BUILDS", defaultConcurrentBuilds()));

/** Hard build budget: a hung build is killed (exit 124) instead of holding the only slot forever. */
export const buildTimeoutMs = () => envInt("RUNNER_BUILD_TIMEOUT_MS", 20 * 60_000, 1000);
const cloneTimeoutMs = () => envInt("RUNNER_CLONE_TIMEOUT_MS", 5 * 60_000, 1000);

/** Micro hosts (<= 1.5 GiB) keep the build heap inside this window: below it Next.js
 *  builds thrash, above it the heap plus BuildKit/native tooling OOMs the daemon. */
export const MICRO_HEAP_MIN_MB = 384;
export const MICRO_HEAP_MAX_MB = 512;

/**
 * Node heap cap for framework builds on small hosts (0 = uncapped); swap absorbs the rest.
 * On a micro host the cap is validated into 384-512 MB: an env override can tune it inside
 * that window but cannot uncap it (0/invalid falls back to 512) or raise it past the window.
 * On larger hosts an override is honoured (0 = uncapped) but clamped to 75% of RAM so a
 * typo cannot hand the build a heap bigger than the host.
 */
export function buildMemoryMb(totalMemBytes: number = os.totalmem(), env: NodeJS.ProcessEnv = process.env): number {
  const micro = totalMemBytes <= 1.5 * 1024 ** 3;
  const raw = (env.RUNNER_BUILD_MEMORY_MB || "").trim();
  const fromEnv = raw ? Number(raw) : NaN;
  if (Number.isFinite(fromEnv)) {
    if (micro) {
      if (fromEnv <= 0) return MICRO_HEAP_MAX_MB;
      return Math.min(MICRO_HEAP_MAX_MB, Math.max(MICRO_HEAP_MIN_MB, Math.floor(fromEnv)));
    }
    if (fromEnv >= 0) {
      const ceiling = Math.max(MICRO_HEAP_MAX_MB, Math.floor((totalMemBytes / 1024 ** 2) * 0.75));
      return Math.min(Math.floor(fromEnv), ceiling);
    }
  }
  if (micro) return MICRO_HEAP_MAX_MB;
  if (totalMemBytes <= 3 * 1024 ** 3) return 1536;
  return 0;
}

/** Build-slot occupancy for /health: limit, builds running, builds queued. */
export function buildConcurrencySnapshot(): { limit: number; active: number; waiting: number } {
  return { limit: buildSlots.limitValue, active: buildSlots.activeCount, waiting: buildSlots.waiting };
}

/** Safe single token for a BuildKit cache attribute value (bucket/region/prefix/key). */
const cacheToken = (v: string | undefined) => (/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test((v || "").trim()) ? (v || "").trim() : "");

/**
 * BuildKit layer-cache args. With RUNNER_BUILDX_CACHE_S3_BUCKET set, the cache lives in S3
 * (per-service prefix) so a replacement/second runner starts warm and the micro's disk is not
 * the cache; credentials come from the runner's environment / instance role. Otherwise the
 * per-service local directory. Clean rebuilds import nothing (--no-cache rebuilds layers)
 * but still export, so the next build is warm. mode=min: mode=max rewrites the whole cache
 * every build, slower than the build itself on a micro.
 */
export function buildxCacheArgs(
  serviceKey: string,
  cleanBuild: boolean,
  env: NodeJS.ProcessEnv = process.env,
  localCacheDir?: string
): { args: string; description: string } {
  const key = cacheToken(serviceKey) || "default";
  const bucket = cacheToken(env.RUNNER_BUILDX_CACHE_S3_BUCKET);
  if (bucket) {
    const region = cacheToken(env.RUNNER_BUILDX_CACHE_S3_REGION || env.AWS_REGION || env.AWS_DEFAULT_REGION) || "us-east-1";
    const prefix = cacheToken(env.RUNNER_BUILDX_CACHE_S3_PREFIX) || "syncbay/buildcache";
    const base = `type=s3,bucket=${bucket},region=${region},prefix=${prefix}/${key}/`;
    return {
      args: `${cleanBuild ? "" : ` --cache-from ${base}`} --cache-to ${base},mode=min`,
      description: `BuildKit S3 cache s3://${bucket}/${prefix}/${key}/`,
    };
  }
  if (!localCacheDir) return { args: "", description: "" };
  return {
    args: `${cleanBuild ? "" : ` --cache-from type=local,src=${shq(localCacheDir)}`} --cache-to type=local,dest=${shq(localCacheDir)},mode=min`,
    description: `BuildKit local cache at ${localCacheDir}`,
  };
}

/** Base images pulled at daemon start so the first customer build does not pay the download. */
export const PREWARM_BASE_IMAGES = ["node:22-bookworm-slim", "nginx:1.27-alpine", "python:3.12-slim"];

/** Pulls the common stack bases in the background (RUNNER_PREWARM_BASE_IMAGES=false disables). */
export async function prewarmBaseImages(
  executor: PipelineExecutor,
  log: (line: string) => void = (l) => console.log(`[runner-daemon] ${l}`)
): Promise<void> {
  if ((process.env.RUNNER_PREWARM_BASE_IMAGES || "").toLowerCase() === "false") return;
  if ((await executor.execute("docker info")).exitCode !== 0) return;
  for (const image of PREWARM_BASE_IMAGES) {
    if ((await executor.execute(`docker image inspect ${image}`)).exitCode === 0) continue;
    log(`Prewarming base image ${image}`);
    const res = await executor.execute(`docker pull ${image}`, { timeoutMs: 10 * 60_000 });
    if (res.exitCode !== 0) log(`Prewarm of ${image} failed (exit ${res.exitCode}); first build will pull it`);
  }
}

/** Error carrying the exit code of the pipeline step that failed. */
class PipelineStepError extends Error {
  public readonly exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.name = "PipelineStepError";
    this.exitCode = exitCode;
  }
}

/** Splits a stdio chunk into trimmed, non-empty lines. */
function splitLines(chunk: Buffer | string): string[] {
  return chunk
    .toString()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

// ─── DEFAULT SYSTEM EXECUTOR ─────────────────────────────────────────────────

export class DefaultPipelineExecutor implements PipelineExecutor {
  public async execute(
    command: string,
    options: { cwd?: string; env?: NodeJS.ProcessEnv; replaceEnv?: boolean; onLog?: (line: string) => void; timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<PipelineCommandResult> {
    if (options.signal?.aborted) {
      return Promise.resolve({ stdout: "", stderr: "Cancelled (superseded by a newer deployment)", exitCode: 130 });
    }
    return new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      // Authenticated tenant build/start command is the product function; runs in the job sandbox with runner secrets stripped.
      const child = spawn(command, { // codeql[js/command-line-injection]
        cwd: options.cwd,
        // Runner secrets (current/next/previous) are stripped from every child
        // environment, whether inherited from the daemon or supplied by the
        // caller/customer: builds and CLIs never need them.
        env: stripRunnerSecretEnv(
          options.replaceEnv ? { ...options.env } : { ...process.env, ...options.env }
        ) as NodeJS.ProcessEnv,
        shell: true,
        // Own process group so a timeout kills the whole tree (docker build, compilers), not the shell.
        detached: process.platform !== "win32",
      });
      const killTree = (signal: NodeJS.Signals) => {
        try {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch {
          child.kill(signal);
        }
      };
      let killTimer: NodeJS.Timeout | undefined;
      let cancelled = false;
      const onAbort = () => {
        cancelled = true;
        const msg = "Cancelled (superseded by a newer deployment); killing build process tree";
        stderr += `\n${msg}`;
        options.onLog?.(msg);
        killTree("SIGTERM");
        killTimer = setTimeout(() => killTree("SIGKILL"), 5_000);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const timeoutTimer =
        options.timeoutMs && options.timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              const msg = `Command timed out after ${Math.round(options.timeoutMs! / 1000)}s and was killed`;
              stderr += `\n${msg}`;
              options.onLog?.(msg);
              killTree("SIGTERM");
              killTimer = setTimeout(() => killTree("SIGKILL"), 10_000);
            }, options.timeoutMs)
          : undefined;

      child.stdout?.on("data", (chunk: Buffer) => {
        const text = chunk.toString();
        stdout += text;
        if (options.onLog) {
          const lines = text.split("\n");
          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed) options.onLog(trimmed);
          }
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString();
        stderr += text;
        if (options.onLog) {
          const lines = text.split("\n");
          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed) options.onLog(trimmed);
          }
        }
      });

      child.on("close", (code) => {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (killTimer) clearTimeout(killTimer);
        options.signal?.removeEventListener("abort", onAbort);
        resolve({
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          exitCode: timedOut ? 124 : cancelled ? 130 : code ?? 0,
        });
      });

      child.on("error", (err: any) => {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (killTimer) clearTimeout(killTimer);
        const msg = err?.message || String(err);
        stderr += "\n" + msg;
        if (options.onLog) options.onLog(msg);
        resolve({
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          exitCode: 1,
        });
      });
    });
  }

  public async probeHealth(url: string, timeoutMs: number = 3000): Promise<boolean> {
    try {
      const parsed = new URL(url);
      const host = parsed.hostname;
      const privateIp = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
      if (parsed.protocol !== "http:" || !privateIp) return false;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);

      const res = await fetch(url, {
        method: "GET",
        signal: controller.signal,
      });
      clearTimeout(timeout);

      // Any valid HTTP response below 500 confirms the application server is up and listening
      return res.status >= 200 && res.status < 500;
    } catch {
      return false;
    }
  }

  public async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.stat(filePath);
      return true;
    } catch {
      return false;
    }
  }
}

// ─── MOCK EXECUTOR (FOR HERMETIC TESTS) ───────────────────────────────────────

export class MockPipelineExecutor implements PipelineExecutor {
  public commands: string[] = [];
  public mockedFiles: Set<string> = new Set();
  public healthProbeSuccess: boolean = true;
  private commandHandlers: Map<RegExp, (cmd: string) => PipelineCommandResult> = new Map();

  constructor() {
    this.initDefaultHandlers();
  }

  private initDefaultHandlers(): void {
    this.commandHandlers.set(/git clone/, () => ({
      stdout: "Cloning into 'repo'...\nremote: Enumerating objects: 154, done.\nremote: Counting objects: 100% (154/154), done.\nremote: Compressing objects: 100% (110/110), done.\nReceiving objects: 100% (154/154), 1.2 MiB | 3.4 MiB/s, done.\nResolving deltas: 100% (45/45), done.",
      stderr: "",
      exitCode: 0,
    }));
    this.commandHandlers.set(/git checkout/, (cmd) => {
      const shaMatch = cmd.match(/git checkout (?:-- )?"([^"]+)"/);
      const sha = shaMatch ? shaMatch[1] : "target";
      return {
        stdout: `Note: switching to '${sha}'.\n\nHEAD is now at ${sha.slice(0, 7)} Deployment target commit`,
        stderr: "",
        exitCode: 0,
      };
    });
    this.commandHandlers.set(/docker image inspect/, () => ({
      stdout: "",
      stderr: "Error: No such image",
      exitCode: 1,
    }));
    this.commandHandlers.set(/docker build/, () => ({
      stdout: "Step 1/5 : FROM node:20-alpine\n ---> a1b2c3d4e5f6\nStep 2/5 : WORKDIR /app\n ---> Running in 1a2b3c4d5e6f\n ---> 2b3c4d5e6f7a\nStep 3/5 : COPY package*.json ./\n ---> 3c4d5e6f7a8b\nStep 4/5 : RUN npm install\n ---> Running in 4d5e6f7a8b9c\nadded 150 packages in 2.5s\n ---> 5e6f7a8b9c0d\nStep 5/5 : COPY . .\n ---> 6f7a8b9c0d1e\nSuccessfully built abc123456\nSuccessfully tagged image:latest",
      stderr: "",
      exitCode: 0,
    }));
    this.commandHandlers.set(/nixpacks build/, () => ({
      stdout: "[nixpacks] Scanning repository files for runtime signatures...\n[nixpacks] Detected runtime: nodejs (nodejs) on Node.js v20\n[knip] Scanning repository tree...\n[knip] ✔ Zero unused dependencies detected\n[nixpacks] Generated 4-phase build plan:\n  Phase 1 (setup):   install system pkgs [nodejs_20, npm]\n  Phase 2 (install): npm install\n  Phase 3 (build):   npm run build\n  Phase 4 (start):   npm start\n[nixpacks] Executing setup phase...\n[nixpacks] Executing install phase...\n[nixpacks] Executing build phase...\n[nixpacks] Build completed successfully\n[nixpacks] Generated container image.",
      stderr: "",
      exitCode: 0,
    }));
    this.commandHandlers.set(/docker run/, () => ({
      stdout: "container_" + Math.random().toString(16).slice(2, 10),
      stderr: "",
      exitCode: 0,
    }));
    this.commandHandlers.set(/docker stop/, () => ({
      stdout: "stopped",
      stderr: "",
      exitCode: 0,
    }));
    this.commandHandlers.set(/docker info/, () => ({
      stdout: "Server Version: 24.0.7",
      stderr: "",
      exitCode: 0,
    }));
    this.commandHandlers.set(/nixpacks --version/, () => ({
      stdout: "nixpacks v1.0.0",
      stderr: "",
      exitCode: 0,
    }));
  }

  public setHandler(pattern: RegExp, handler: (cmd: string) => PipelineCommandResult): void {
    for (const key of Array.from(this.commandHandlers.keys())) {
      if (key.source === pattern.source) {
        this.commandHandlers.delete(key);
      }
    }
    const updated = new Map<RegExp, (cmd: string) => PipelineCommandResult>();
    updated.set(pattern, handler);
    for (const [k, v] of this.commandHandlers.entries()) {
      updated.set(k, v);
    }
    this.commandHandlers = updated;
  }

  public async execute(
    command: string,
    options?: { cwd?: string; env?: NodeJS.ProcessEnv; onLog?: (line: string) => void }
  ): Promise<PipelineCommandResult> {
    this.commands.push(command);
    for (const [pattern, handler] of this.commandHandlers.entries()) {
      if (pattern.test(command)) {
        const res = handler(command);
        if (options?.onLog) {
          if (res.stdout) {
            for (const line of res.stdout.split("\n")) {
              if (line.trim()) options.onLog(line.trim());
            }
          }
          if (res.stderr) {
            for (const line of res.stderr.split("\n")) {
              if (line.trim()) options.onLog(line.trim());
            }
          }
        }
        return res;
      }
    }
    return { stdout: "ok", stderr: "", exitCode: 0 };
  }

  public async probeHealth(_url: string): Promise<boolean> {
    return this.healthProbeSuccess;
  }

  public async fileExists(filePath: string): Promise<boolean> {
    const normalized = filePath.replace(/\\/g, "/");
    for (const f of this.mockedFiles) {
      if (f.replace(/\\/g, "/") === normalized) {
        return true;
      }
    }
    return false;
  }
}

function createDefaultExecutor(): PipelineExecutor {
  if ((process.env.RUNNER_DRIVER || "").toLowerCase() === "mock") {
    console.log("[pipeline] RUNNER_DRIVER=mock — using MockPipelineExecutor");
    return new MockPipelineExecutor();
  }
  const isServerless = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (isServerless && !process.env.RUNNER_URL) {
    console.log("[pipeline] Serverless environment without RUNNER_URL — using MockPipelineExecutor");
    return new MockPipelineExecutor();
  }
  try {
    execSync("git --version", { stdio: "ignore" });
    console.log("[pipeline] Using DefaultPipelineExecutor");
    return new DefaultPipelineExecutor();
  } catch (err) {
    console.warn("[pipeline] Native git not found, activating serverless MockPipelineExecutor fallback:", err);
    return new MockPipelineExecutor();
  }
}

// ─── BUILD STRATEGY SELECTION ─────────────────────────────────────────────────

type BuilderPreference = "auto" | "template" | "nixpacks" | "dockerfile";
const BUILDER_PREFERENCES: BuilderPreference[] = ["auto", "template", "nixpacks", "dockerfile"];

/**
 * The builder a deploy should use: the service's `SYNCBAY_BUILDER` variable, else the runner's
 * `RUNNER_BUILDER`, else `auto` (Dockerfile → stack template → Nixpacks → native process).
 */
export function builderPreference(
  serviceEnv?: Record<string, string>,
  runnerEnv: NodeJS.ProcessEnv = process.env
): { preference: BuilderPreference; source: string; invalid?: string } {
  for (const [source, raw] of [
    ["SYNCBAY_BUILDER", serviceEnv?.SYNCBAY_BUILDER],
    ["RUNNER_BUILDER", runnerEnv.RUNNER_BUILDER],
  ] as const) {
    const value = (raw || "").trim().toLowerCase();
    if (!value) continue;
    if ((BUILDER_PREFERENCES as string[]).includes(value)) return { preference: value as BuilderPreference, source };
    return { preference: "auto", source, invalid: raw };
  }
  return { preference: "auto", source: "default" };
}

/** Runner settings and credentials that customer code must never see (RUNNER_SECRET signs every runner API call). */
const RUNNER_ONLY_ENV = /^(RUNNER_|SYNCBAY_|CLOUDFLARE_|TUNNEL_|R2_|AWS_|GITHUB_|GH_|NPM_TOKEN$|DOCKER_|DATABASE_URL$|REDIS_URL$|DIRECT_URL$)/i;

/** The runner's own environment minus its secrets and settings: the base for native app processes. */
export function hostEnvForApps(): NodeJS.ProcessEnv {
  return stripRunnerSecretEnv(
    Object.fromEntries(Object.entries(process.env).filter(([key]) => !RUNNER_ONLY_ENV.test(key)))
  ) as NodeJS.ProcessEnv;
}

/**
 * Writes a runner-owned file inside a repo-controlled directory without following symlinks: the
 * old entry (possibly a symlink planted by the repo) is removed, then the file is created with
 * O_CREAT|O_EXCL, which never follows a link. The runner runs as root; following a link here would
 * let a repository overwrite any file on the host.
 */
export async function writeOwnFile(file: string, data: string | Buffer): Promise<void> {
  await fs.rm(file, { force: true });
  await fs.writeFile(file, data, { flag: "wx", mode: 0o600 }); // codeql[js/insecure-temporary-file] O_EXCL in job-private dir, symlink removed first
}

/**
 * Reads a small regular file from the repository, or null: symlinks, FIFOs and devices are refused
 * (O_NOFOLLOW | O_NONBLOCK), so a repo cannot make the runner read host files such as
 * /proc/self/environ or block on /dev/zero.
 */
export async function readRepoFile(file: string, max = 512 * 1024): Promise<string | null> {
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(file, fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW | fsSync.constants.O_NONBLOCK);
    const st = await fh.stat();
    if (!st.isFile() || st.size > max) return null;
    return await fh.readFile("utf8"); // codeql[js/insecure-temporary-file] O_NOFOLLOW regular-file size-capped read
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => null);
  }
}

/** Largest file the stack detector reads (manifests are small; this keeps a stray blob out of memory). */
const STACK_FILE_MAX_BYTES = 512 * 1024;

/** Synchronous, read-only view of a source directory for `detectStack()`. */
export function stackFilesFor(dir: string): StackFiles {
  const resolve = (rel: string) => path.join(dir, rel);
  // Only regular files inside the repository: a manifest that is a symlink (to a host file, or out
  // of the tree through a symlinked directory) is ignored.
  let rootReal: string | null = null;
  const inside = (file: string): boolean => {
    try {
      rootReal ??= fsSync.realpathSync(dir);
      const real = fsSync.realpathSync(file);
      return real === rootReal || real.startsWith(rootReal + path.sep);
    } catch {
      return false;
    }
  };
  return {
    exists: (rel) => fsSync.existsSync(resolve(rel)) && inside(resolve(rel)),
    read: (rel) => {
      let fd: number | undefined;
      try {
        const file = resolve(rel);
        if (!inside(file)) return null;
        fd = fsSync.openSync(file, fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW | fsSync.constants.O_NONBLOCK);
        const stat = fsSync.fstatSync(fd);
        if (!stat.isFile() || stat.size > STACK_FILE_MAX_BYTES) return null;
        return fsSync.readFileSync(fd, "utf8"); // codeql[js/insecure-temporary-file] O_NOFOLLOW regular-file size-capped read
      } catch {
        return null;
      } finally {
        if (fd !== undefined) fsSync.closeSync(fd);
      }
    },
    list: (rel) => {
      try {
        if (!inside(resolve(rel))) return [];
        return fsSync.readdirSync(resolve(rel));
      } catch {
        return [];
      }
    },
  };
}

/** Proxy variables Docker passes to RUN steps as predefined build args. */
const PROXY_BUILD_ARGS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"];

/**
 * Extra `docker build` flags from the runner's environment: `--network` from `RUNNER_BUILD_NETWORK`
 * (host | none | default) and `--build-arg NAME` for each proxy variable that is set. Only names go
 * on the command line; Docker reads the values from the CLI's environment, so a proxy URL with
 * credentials never reaches the build log.
 */
export function dockerBuildFlags(env: NodeJS.ProcessEnv = process.env): string[] {
  const flags: string[] = [];
  const network = (env.RUNNER_BUILD_NETWORK || "").trim().toLowerCase();
  if (["host", "none", "default"].includes(network)) flags.push(`--network ${network}`);
  for (const name of PROXY_BUILD_ARGS) if (env[name]) flags.push(`--build-arg ${name}`);
  return flags;
}

const describeStack = (stack: DetectedStack) => `${stack.label}${stack.framework ? ` (${stack.framework})` : ""}`;
const stackTag = (stack: DetectedStack | null) => (stack ? `${stack.id}${stack.framework ? `/${stack.framework}` : ""}` : undefined);

// ─── BUILD PIPELINE IMPLEMENTATION ───────────────────────────────────────────

export class BuildPipeline {
  private readonly executor: PipelineExecutor;
  private readonly portManager: PortManager;
  private activeProcesses: Map<string, ChildProcess> = new Map();
  private activeProcessPorts: Map<string, number> = new Map();
  /** How each instance was launched, kept after a stop so restart/rollback can revive it. */
  private launchSpecs: Map<string, LaunchSpec> = new Map();

  constructor(options: { executor?: PipelineExecutor; portManager?: PortManager } = {}) {
    this.executor = options.executor || createDefaultExecutor();
    this.portManager = options.portManager || defaultPortManager;
  }

  private launchSpecDir(): string | null {
    const stateDir = (process.env.RUNNER_STATE_DIR || "").trim();
    if (!stateDir) return null;
    const dir = path.join(stateDir, "launch-specs");
    try { fsSync.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
    return dir;
  }

  private saveLaunchSpecToDisk(instanceId: string, spec: LaunchSpec): void {
    if (spec.kind !== "docker") return; // process specs contain env vars — never persist
    const dir = this.launchSpecDir();
    if (!dir) return;
    try {
      const { env: _, ...safe } = spec;
      const tmp = path.join(dir, `${instanceId}.json.tmp`);
      fsSync.writeFileSync(tmp, JSON.stringify(safe), { mode: 0o600 });
      fsSync.renameSync(tmp, path.join(dir, `${instanceId}.json`));
    } catch {}
  }

  private deleteLaunchSpecFromDisk(instanceId: string): void {
    const dir = this.launchSpecDir();
    if (!dir) return;
    try { fsSync.unlinkSync(path.join(dir, `${instanceId}.json`)); } catch {}
  }

  private loadLaunchSpecsFromDisk(): void {
    const dir = this.launchSpecDir();
    if (!dir) return;
    let files: string[];
    try { files = fsSync.readdirSync(dir); } catch { return; }
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const instanceId = file.slice(0, -5);
      try {
        const raw = fsSync.readFileSync(path.join(dir, file), "utf8");
        const spec = JSON.parse(raw) as LaunchSpec;
        if (!spec.kind || !spec.runCmd) { fsSync.unlinkSync(path.join(dir, file)); continue; }
        this.launchSpecs.set(instanceId, spec);
      } catch {
        try { fsSync.unlinkSync(path.join(dir, file)); } catch {}
      }
    }
  }

  /**
   * Stops a running container or native child process.
   */
  public async stopContainer(containerId: string): Promise<{ stopped: boolean; releasedPort?: number }> {
    let stopped = false;
    const releasedPort = this.activeProcessPorts.get(containerId) || this.portManager.getPortForJob(containerId);

    if (this.activeProcesses.has(containerId)) {
      const child = this.activeProcesses.get(containerId);
      if (child && child.pid) {
        try {
          process.kill(-child.pid, "SIGTERM");
          stopped = true;
        } catch {
          try {
            child.kill("SIGTERM");
            stopped = true;
          } catch {}
        }
      }
      this.activeProcesses.delete(containerId);
    } else {
      try {
        const safeContainerId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(containerId) ? containerId : "";
        const res = safeContainerId ? await this.executor.execute(`docker stop ${safeContainerId} && docker rm -f ${safeContainerId}`) : { exitCode: 1 };
        stopped = res.exitCode === 0;
      } catch {}
    }

    if (releasedPort !== undefined) {
      this.portManager.releasePort(releasedPort);
    } else {
      this.portManager.releaseJobPort(containerId);
    }

    this.activeProcessPorts.delete(containerId);
    this.deleteLaunchSpecFromDisk(containerId);
    // Drop every alias (job id, older instance ids) of the freed port: it is no longer a live app
    // port, so the proxy must stop forwarding to it (another process or a database may take it).
    if (releasedPort !== undefined) {
      for (const [id, port] of this.activeProcessPorts) {
        if (port === releasedPort) this.activeProcessPorts.delete(id);
      }
    }
    return { stopped, releasedPort };
  }

  /**
   * True when `port` is the host port of an app instance this pipeline launched (or adopted after
   * a daemon restart) and has not stopped. The daemon's reverse proxy forwards only to these
   * ports: never to databases, the daemon itself or a port that is merely reserved.
   */
  public isLiveAppPort(port: number): boolean {
    for (const p of this.activeProcessPorts.values()) if (p === port) return true;
    return false;
  }

  /**
   * Re-discovers app containers that kept running while the daemon restarted (they use
   * `--restart unless-stopped`; the auto-updater restarts the daemon). Matches containers labelled
   * `syncbay.app-job`, and, for containers started by runners before 1.7.0, `syncbay-*` names that
   * are not managed databases. Their published host ports become live app ports again.
   * Returns how many instances were adopted; never throws.
   */
  public async adoptRunningContainers(): Promise<number> {
    // Restore persisted launch specs so restartContainer() works for containers stopped before restart.
    this.loadLaunchSpecsFromDisk();
    let adopted = 0;
    try {
      const res = await this.executor.execute(
        `docker ps -a --no-trunc --format '{{.ID}}|{{.Names}}|{{.Label "syncbay.app-job"}}|{{.Label "syncbay.managed-db"}}|{{.Ports}}|{{.State}}'`
      );
      if (res.exitCode !== 0) return 0;
      for (const line of res.stdout.split("\n")) {
        const [id, name, appJob, managedDb, ports, state] = line.trim().split("|");
        if (!id || managedDb) continue;
        if (!appJob && !(name?.startsWith("syncbay-") && !name.startsWith("syncbay-db-"))) continue;
        const hostPorts = [...(ports || "").matchAll(/:(\d+)->\d+\/tcp/g)].map((m) => Number(m[1]));
        // Registry persistence across host resize/reboot: a labelled app
        // container that is exited/created but still has a persisted launch
        // spec was live before the restart (an intentional stop removes both
        // the container and the spec). Start it again instead of leaving the
        // service "not found" until a manual redeploy.
        const spec = this.launchSpecs.get(id) || (appJob ? this.launchSpecs.get(appJob) : undefined);
        if (state && state !== "running") {
          if (!appJob || !spec) continue;
          const started = await this.executor.execute(`docker start ${id}`).catch(() => null);
          if (!started || started.exitCode !== 0) continue;
        }
        const port = hostPorts.find((p) => p >= 1 && p <= 65535) || spec?.port;
        if (!port || this.isLiveAppPort(port)) continue;
        if (!this.portManager.isPortAllocated(port)) {
          try {
            this.portManager.reservePortSync(port, undefined, appJob || id);
          } catch {
            // Outside the app port range: a labelled app is still adopted (the range may have
            // changed), an unlabelled `syncbay-*` container is not one of ours.
            if (!appJob) continue;
          }
        }
        this.activeProcessPorts.set(id, port);
        if (appJob) this.activeProcessPorts.set(appJob, port);
        adopted++;
      }
    } catch {
      return adopted;
    }
    return adopted;
  }

  /**
   * State and bridge IP of a Docker container; null when it cannot be inspected. `crashed` covers
   * an exited container and one caught in a restart loop (the restart policy keeps reviving it).
   */
  private async inspectContainer(
    containerId: string
  ): Promise<{ running: boolean; crashed: boolean; exitCode: number; ip: string; exposed: number[] } | null> {
    const res = await this.executor.execute(
      `docker inspect -f '{{.State.Status}}|{{.State.ExitCode}}|{{.RestartCount}}|{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}|{{json .Config.ExposedPorts}}' ${containerId}`
    );
    const parts = res.stdout.trim().split("|");
    if (res.exitCode !== 0 || parts.length < 5) return null;
    const status = parts[0];
    const restarts = Number(parts[2]) || 0;
    const exposed = [...parts.slice(4).join("|").matchAll(/"(\d+)\/tcp"/g)].map((m) => Number(m[1]));
    return {
      running: status === "running",
      crashed: status === "exited" || status === "dead" || restarts >= 2,
      exitCode: Number(parts[1]) || 0,
      ip: parts[3].trim().split(/\s+/)[0] || "",
      exposed,
    };
  }

  /** Last lines the container wrote (stdout + stderr), with secrets redacted. */
  private async containerLogs(containerId: string, lines = 40): Promise<string> {
    const res = await this.executor.execute(`docker logs --tail ${lines} ${containerId}`);
    return redactSecrets(tailText(`${res.stdout}\n${res.stderr}`, lines, 3000));
  }

  /**
   * Finds the port the app answers on when it ignores `PORT`. Reads the container's listening
   * sockets (`/proc/net/tcp`); images without a shell fall back to EXPOSEd and common ports.
   * A candidate is accepted only if it answers HTTP on the container's bridge address.
   */
  private async detectContainerPort(
    containerId: string,
    state: { ip: string; exposed: number[] },
    currentPort: number
  ): Promise<{ port: number | null; hint: string }> {
    let candidates: number[] = [];
    let hint = "";
    const sockets = await this.executor.execute(`docker exec ${containerId} sh -c 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; true'`);
    if (sockets.exitCode === 0 && sockets.stdout.includes(":")) {
      const listening = parseListeningPorts(sockets.stdout);
      if (listening.some((l) => l.port === currentPort && !l.loopbackOnly)) return { port: null, hint: "" };
      candidates = listening.filter((l) => !l.loopbackOnly).map((l) => l.port);
      const loopback = listening.filter((l) => l.loopbackOnly).map((l) => l.port);
      if (candidates.length === 0 && loopback.length > 0) {
        hint = `The app listens on 127.0.0.1:${loopback.join(", ")} inside its container, which cannot be reached from outside. Bind it to 0.0.0.0 (for example \`--host 0.0.0.0\`, or read the HOST variable).`;
      }
    } else {
      candidates = [...new Set([...state.exposed, ...COMMON_APP_PORTS])];
    }
    if (!state.ip) return { port: null, hint };
    for (const port of candidates) {
      if (port === currentPort) continue;
      if (await this.executor.probeHealth(`http://${state.ip}:${port}/`, 800)) return { port, hint };
    }
    return { port: null, hint };
  }

  private rememberLaunch(instanceId: string, spec: LaunchSpec): void {
    this.launchSpecs.delete(instanceId);
    this.launchSpecs.set(instanceId, spec);
    this.saveLaunchSpecToDisk(instanceId, spec);
    while (this.launchSpecs.size > MAX_LAUNCH_SPECS) {
      const oldest = this.launchSpecs.keys().next().value;
      if (oldest === undefined) break;
      this.launchSpecs.delete(oldest);
      this.deleteLaunchSpecFromDisk(oldest);
    }
  }

  /** Kills a native process group and waits (up to `timeoutMs`) for it to exit. */
  private async terminateProcess(child: ChildProcess, timeoutMs = 5000): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const signal = (sig: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, sig);
      } catch {
        try {
          child.kill(sig);
        } catch {}
      }
    };
    signal("SIGTERM");
    const timer = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), timeoutMs));
    if ((await Promise.race([exited.then(() => "exited" as const), timer])) === "timeout") {
      signal("SIGKILL");
      await Promise.race([exited, new Promise((r) => setTimeout(r, 1000))]);
    }
  }

  /**
   * Stops an instance and starts it again from its launch spec on the same port when that port
   * is still free (otherwise a new one). Works for running and for stopped instances (used by
   * rollback). A native process gets a new `proc_<pid>` id; a Docker container is re-created.
   */
  public async restartContainer(
    containerId: string,
    onLog?: (line: string) => void
  ): Promise<{ restarted: boolean; containerId: string; port?: number; error?: string; exitCode?: number }> {
    const log = (msg: string) => onLog?.(`[pipeline] ${redactSecrets(msg)}`);
    const spec = this.launchSpecs.get(containerId);
    if (!spec) {
      if (containerId.startsWith("proc_") || !/^[a-zA-Z0-9_.-]+$/.test(containerId)) {
        return { restarted: false, containerId, error: `No launch record for instance ${containerId}` };
      }
      const res = await this.executor.execute(`docker restart ${containerId}`);
      return res.exitCode === 0
        ? { restarted: true, containerId, port: this.activeProcessPorts.get(containerId) }
        : { restarted: false, containerId, error: res.stderr || res.stdout, exitCode: res.exitCode };
    }

    log(`Restarting instance ${containerId} (${spec.kind})`);
    if (spec.kind === "process") {
      const child = this.activeProcesses.get(containerId);
      if (child) await this.terminateProcess(child);
      this.activeProcesses.delete(containerId);
    } else {
      await this.executor.execute(`docker rm -f ${spec.containerName}`).catch(() => null);
    }
    this.activeProcessPorts.delete(containerId);

    // Keep the port when it is still ours or free; otherwise allocate another one.
    let port = spec.port;
    const owner = this.portManager.getAllocations().find((a) => a.port === port);
    if (owner && owner.jobId !== spec.jobId) {
      port = await this.portManager.allocatePort(spec.serviceId, spec.jobId);
    } else if (!owner) {
      this.portManager.reservePortSync(port, spec.serviceId, spec.jobId);
    }

    let newId: string;
    let exitCode: number | null = null;
    const stderrTail: string[] = [];
    if (spec.kind === "process") {
      const spawnEnv = stripRunnerSecretEnv({
        ...spec.env,
        PORT: String(port),
        HTTP_PORT: String(port),
        SERVER_PORT: String(port),
      }) as NodeJS.ProcessEnv;
      const child: ChildProcess = spawn(spec.runCmd, {
        cwd: spec.cwd || process.cwd(),
        env: spawnEnv,
        shell: true,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      newId = `proc_${child.pid}`;
      this.activeProcesses.set(newId, child);
      this.activeProcesses.set(spec.jobId, child);
      child.stdout?.on("data", (c: Buffer) => splitLines(c).forEach((l) => log(`[app:stdout] ${l}`)));
      child.stderr?.on("data", (c: Buffer) =>
        splitLines(c).forEach((l) => {
          stderrTail.push(l);
          if (stderrTail.length > STARTUP_STDERR_LINES) stderrTail.shift();
          log(`[app:stderr] ${l}`);
        })
      );
      child.on("exit", (code: number | null, signal: string | null) => {
        exitCode = code !== null ? code : signal ? 128 : 1;
        if (this.activeProcesses.get(newId) === child) this.activeProcesses.delete(newId);
        if (this.activeProcesses.get(spec.jobId) === child) this.activeProcesses.delete(spec.jobId);
        this.activeProcessPorts.delete(newId);
      });
    } else {
      const res = await this.executor.execute(spec.runCmd.replace("{{PORT}}", String(port)), {
        env: stripRunnerSecretEnv({ ...spec.env }) as NodeJS.ProcessEnv,
      });
      if (res.exitCode !== 0) {
        this.portManager.releasePort(port);
        return { restarted: false, containerId, error: `docker run failed: ${res.stderr || res.stdout}`, exitCode: res.exitCode };
      }
      newId = res.stdout.trim().split("\n").pop() || spec.containerName!;
    }
    this.activeProcessPorts.set(newId, port);
    this.activeProcessPorts.set(spec.jobId, port);

    const deadline = Date.now() + healthTimeoutMs();
    let healthy = false;
    while (Date.now() < deadline) {
      if (exitCode !== null) break;
      healthy =
        (await this.executor.probeHealth(`http://127.0.0.1:${port}${spec.healthPath}`, 1000)) ||
        (await this.executor.probeHealth(`http://127.0.0.1:${port}/`, 1000));
      if (healthy) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    this.launchSpecs.delete(containerId);
    this.rememberLaunch(newId, { ...spec, port });
    if (!healthy) {
      const detail = stderrTail.join("\n") || (exitCode !== null ? `exited with code ${exitCode}` : "no HTTP response");
      log(`[build:error] Restarted instance ${newId} is not healthy: ${detail}`);
      await this.stopContainer(newId).catch(() => null);
      return { restarted: false, containerId: newId, port, error: `Restarted instance is not healthy: ${detail}`, exitCode: exitCode ?? 1 };
    }
    log(`Instance restarted as ${newId} on port ${port}`);
    return { restarted: true, containerId: newId, port };
  }

  /** One build per service at a time: they share the stable workspace and cache mounts. */
  private serviceLocks = new Map<string, Promise<unknown>>();

  /**
   * Executes the automated container build & deployment pipeline. Builds for the same service
   * serialise (shared workspace/caches); different services still build in parallel up to the
   * build-slot limit.
   */
  public async execute(options: PipelineOptions): Promise<PipelineResult> {
    const key = options.serviceId || options.serviceName || options.jobId;
    const previous = this.serviceLocks.get(key) ?? Promise.resolve();
    const run = previous.then(
      () => this.executeInner(options),
      () => this.executeInner(options)
    );
    this.serviceLocks.set(
      key,
      run.then(
        () => undefined,
        () => undefined
      )
    );
    return run;
  }

  private async executeInner(options: PipelineOptions): Promise<PipelineResult> {
    const startTime = Date.now();
    if (options.signal?.aborted) {
      return { success: false, jobId: options.jobId, strategy: "template", imageTag: "", logs: [], durationMs: 0, error: "Cancelled (superseded by a newer deployment)", exitCode: 130 };
    }
    const logs: string[] = [];
    const log = (msg: string) => {
      const entry = `[pipeline] ${redactSecrets(msg)}`;
      logs.push(entry);
      if (options.onLog) {
        options.onLog(entry);
      }
    };

    const jobId = options.jobId;
    const serviceName = (options.serviceName || "service").toLowerCase().replace(/[^a-z0-9_-]/g, "-");
    const safeJobTag = jobId.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 8) || "job";
    const imageTag = `syncbay-${serviceName}:${safeJobTag}`;
    // Stable per-service tag used as the BuildKit inline cache source on subsequent builds.
    const cacheTag = `syncbay-${serviceName}:buildcache`;
    // One container per deployment: a fast redeploy reuses the build id as job id, and its new
    // container must start beside the live one (which is only stopped after this one is healthy).
    const deployTag = (options.deploymentId || "").replace(/[^a-zA-Z0-9]/g, "").slice(-6).toLowerCase();
    const containerName = `syncbay-${serviceName}-${safeJobTag}${deployTag ? `-${deployTag}` : ""}`;
    /** Lets a restarted daemon re-adopt this app container (`adoptRunningContainers`). */
    const appJobLabel = jobId.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 128) || "job";
    const targetPort = Number.isInteger(options.targetPort) && options.targetPort! >= 1 && options.targetPort! <= 65535 ? options.targetPort! : 3000;
    // Stable per-service workspace: the clone, dependency caches and framework caches survive
    // across deployments (a per-build directory re-cloned and re-downloaded everything). The
    // per-service lock above makes sharing it safe.
    const workspaceKeyRaw = (options.serviceId || serviceName).replace(/[^a-zA-Z0-9_.-]/g, "-");
    const workspaceKey = workspaceKeyRaw === "." || workspaceKeyRaw === ".." || workspaceKeyRaw.startsWith(".") ? `svc-${workspaceKeyRaw.replace(/^\.+/, "") || "service"}` : workspaceKeyRaw;
    const baseWorkDir = options.workDir || path.join(process.cwd(), ".runner_workspace", "services", workspaceKey);
    // Content-addressed image tag: redeploying the same commit reuses the built image outright.
    const commitTag = options.commitSha && /^[0-9a-f]{7,64}$/i.test(options.commitSha.trim()) ? `syncbay-${serviceName}:sha-${options.commitSha.trim().slice(0, 12).toLowerCase()}` : null;

    log(`Initiating automated build pipeline for job ${jobId} (Service: ${serviceName})`);

    let assignedPort: number | undefined;
    let containerPort: number | undefined;
    /** (Re)creates the Docker container with the host port mapped to `appPort`; set by the Docker strategies. */
    let dockerLaunch: ((appPort: number, name?: string, hostPort?: number) => Promise<string>) | null = null;
    const replicaPorts: number[] = [];
    const runtimeEnv = async (runtime: "docker" | "process"): Promise<Record<string, string>> => {
      // Reserved runner-secret names are dropped from service environment, so
      // they cannot reach a container, build step or native app process.
      const base = stripRunnerSecretEnv({ ...(options.environmentVariables || {}) });
      if (!options.rewriteEnv) return base;
      const { env, notes } = await options.rewriteEnv(base, runtime, { serviceId: options.serviceId, databaseIds: options.databaseIds });
      for (const note of notes) log(note);
      return stripRunnerSecretEnv(env);
    };
    let containerId: string | undefined;
    let strategy: BuildStrategy = "nixpacks";
    let stack: DetectedStack | null = null;
    let childExitCode: number | null = null;
    let childErrorMsg: string | null = null;
    let childStdioClosed = false;
    const startupStderrLines: string[] = [];

    try {
      // Step 1: Workspace setup
      log(`Setting up build workspace at: ${baseWorkDir}`);
      let sourceDir = baseWorkDir;

      // Step 2: Git checkout if repoUrl provided (prebuilt images need no source)
      if (options.repoUrl && !options.prebuiltImage && !options.prebuiltTarball) {
        if (typeof options.repoUrl !== "string" || !options.repoUrl.trim()) {
          throw new Error("Invalid git repoUrl: repository URL must be a non-empty string");
        }
        let trimmedUrl = options.repoUrl.trim();
        // Support GitHub shorthand: "owner/repo" -> "https://github.com/owner/repo.git"
        if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(trimmedUrl)) {
          trimmedUrl = `https://github.com/${trimmedUrl}.git`;
        }

        if (!/^https:\/\//i.test(trimmedUrl)) {
          throw new Error("Invalid git repoUrl: only https:// repository URLs are allowed");
        }
        if (/[\s;`$|&><'"\\]/.test(trimmedUrl) || trimmedUrl.startsWith("-")) {
          throw new Error(`Invalid git repoUrl "${options.repoUrl}": contains disallowed shell characters or flags`);
        }

        let branchFlag = "";
        if (options.branch) {
          const trimmedBranch = options.branch.trim();
          if (!/^[a-zA-Z0-9._/-]+$/.test(trimmedBranch) || trimmedBranch.startsWith("-")) {
            throw new Error(`Invalid git branch "${options.branch}": must match ^[a-zA-Z0-9._/-]+$ and not start with '-'`);
          }
          branchFlag = `-b ${trimmedBranch}`;
        }

        if (options.commitSha) {
          const trimmedSha = options.commitSha.trim();
          if (!/^[a-zA-Z0-9._/-]+$/.test(trimmedSha) || trimmedSha.startsWith("-")) {
            throw new Error(`Invalid commit SHA "${options.commitSha}": contains disallowed shell characters or flags`);
          }
        }

        // Customer variables are for the app, not for git on the runner host: GIT_CONFIG_* or
        // GIT_SSH_COMMAND from a service's environment would execute on this machine.
        const gitEnv: NodeJS.ProcessEnv = stripRunnerSecretEnv({ ...process.env, GIT_TERMINAL_PROMPT: "0" });

        // Reuse the existing clone so dependency and build caches survive — even for a clean
        // rebuild, which purges artifacts and bypasses the layer cache but must not re-clone.
        // Fetch is shallow: only the target ref, never full history.
        let reusedClone = false;
        if (await this.executor.fileExists(path.join(baseWorkDir, ".git"))) {
          log(`${options.cleanBuild ? "Clean rebuild" : "Fast redeploy"} — reusing existing clone at ${baseWorkDir}`);
          const fetchTarget = options.commitSha?.trim() || options.branch?.trim() || "HEAD";
          const fetchCmd = `git remote set-url origin "${trimmedUrl}" && git fetch --depth 1 --no-tags origin "${fetchTarget}" && git checkout -f FETCH_HEAD`;
          log(`Updating repository: ${fetchCmd}`);
          const fetchRes = await this.executor.execute(fetchCmd, { cwd: baseWorkDir, env: gitEnv, onLog: log, timeoutMs: cloneTimeoutMs(), signal: options.signal });
          if (fetchRes.exitCode === 0) {
            reusedClone = true;
          } else {
            log(`[git:warn] git fetch failed (exit code ${fetchRes.exitCode}); falling back to a fresh clone`);
          }
        }

        if (!reusedClone) {
          // Clean existing workspace directory before clone to prevent non-empty destination collision
          await fs.rm(baseWorkDir, { recursive: true, force: true }).catch(() => null);
          await fs.mkdir(path.dirname(baseWorkDir), { recursive: true }).catch(() => null);

          // Shallow single-branch clone: a deploy needs one commit, not the repo's whole history.
          const cloneCmd = `git clone --depth 1 --single-branch --no-tags ${branchFlag ? branchFlag + " " : ""}-- "${trimmedUrl}" "${baseWorkDir}"`;
          log(`Cloning repository: ${cloneCmd}`);
          const cloneRes = await this.executor.execute(cloneCmd, { env: gitEnv, onLog: log, timeoutMs: cloneTimeoutMs(), signal: options.signal });
          if (cloneRes.exitCode !== 0) {
            const errMsg = cloneRes.stderr || cloneRes.stdout || `Git clone exited with code ${cloneRes.exitCode}`;
            log(`[build:error] ${errMsg}`);
            throw new PipelineStepError(`Git clone failed: ${errMsg}`, cloneRes.exitCode);
          }
        }

        if (options.commitSha) {
          const safeSha = options.commitSha.trim();
          log(`Checking out target commit: ${safeSha}`);
          const checkoutRes = await this.executor.execute(`git checkout "${safeSha}"`, {
            cwd: baseWorkDir,
            onLog: log,
          });
          if (checkoutRes.exitCode !== 0) {
            // A shallow clone only holds the branch tip; fetch the exact commit (still depth 1).
            const fetchSha = await this.executor.execute(`git fetch --depth 1 --no-tags origin "${safeSha}" && git checkout -f FETCH_HEAD`, {
              cwd: baseWorkDir,
              env: gitEnv,
              onLog: log,
              timeoutMs: cloneTimeoutMs(),
            });
            if (fetchSha.exitCode !== 0) {
              const errMsg = checkoutRes.stderr || checkoutRes.stdout || `Git checkout exited with code ${checkoutRes.exitCode}`;
              log(`[git:warn] Target commit ${safeSha} not found or checkout failed: ${errMsg}`);
              log(`[git] Proceeding build with latest repository HEAD on ${options.branch || "default"} branch`);
            } else {
              log(`Checked out target commit: ${safeSha}`);
            }
          } else {
            log(`Checked out target commit: ${safeSha}`);
          }
        }
      } else {
        await fs.mkdir(baseWorkDir, { recursive: true }).catch(() => null);
      }

      if (options.rootDir) {
        // The root directory must stay inside the clone: no "..", no absolute path, and no symlinked
        // directory leading out of it (another job's workspace, or the host).
        const rel = path.posix.normalize(String(options.rootDir).replace(/\\/g, "/")).replace(/^\.\//, "");
        if (path.posix.isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.includes("\0")) {
          throw new PipelineStepError(`Invalid root directory "${options.rootDir}": it must be a path inside the repository`, 1);
        }
        sourceDir = path.join(baseWorkDir, rel);
        const [real, base] = await Promise.all([fs.realpath(sourceDir).catch(() => sourceDir), fs.realpath(baseWorkDir).catch(() => baseWorkDir)]);
        if (real !== base && !real.startsWith(base + path.sep)) {
          throw new PipelineStepError(`Root directory "${options.rootDir}" leads outside the repository`, 1);
        }
      }

      // If workspace has no starter application files and no repo was provided, provision starter app
      const hasPkg = await this.executor.fileExists(path.join(sourceDir, "package.json"));
      const hasDf = await this.executor.fileExists(path.join(sourceDir, "Dockerfile"));
      const hasIdx = (await this.executor.fileExists(path.join(sourceDir, "index.js"))) || (await this.executor.fileExists(path.join(sourceDir, "server.js")));
      const hasHtml = (await this.executor.fileExists(path.join(sourceDir, "index.html"))) ||
                      (await this.executor.fileExists(path.join(sourceDir, "dist", "index.html"))) ||
                      (await this.executor.fileExists(path.join(sourceDir, "build", "index.html"))) ||
                      (await this.executor.fileExists(path.join(sourceDir, "out", "index.html")));
      // The platform's own starter app is not a customer project: it keeps the Nixpacks/native path.
      const starterMarker = path.join(sourceDir, STARTER_MARKER);
      let provisionedStarter = !options.repoUrl && fsSync.existsSync(starterMarker);
      // A workspace that already holds a recognised project (go.mod, requirements.txt …) is never overwritten.
      if (!options.prebuiltImage && !hasPkg && !hasDf && !hasIdx && !hasHtml && !options.repoUrl && !detectStack(stackFilesFor(sourceDir))) {
        provisionedStarter = true;
        await writeOwnFile(starterMarker, "Starter app written by the Syncbay runner\n").catch(() => null);
        const starter = `const http = require("http");
const port = parseInt(process.env.PORT || "${targetPort}", 10);
const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "ok", service: "${serviceName}", port }));
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end("<!DOCTYPE html><html><head><title>${serviceName} - Syncbay</title></head><body style='font-family:sans-serif;padding:2rem'><h1>🚀 Syncbay Application (${serviceName})</h1><p>Service is live and serving traffic on port <strong>" + port + "</strong>.</p></body></html>");
});
server.listen(port, "0.0.0.0", () => {
  console.log("Syncbay application [${serviceName}] active on port " + port);
});
`;
        await writeOwnFile(path.join(sourceDir, "server.cjs"), starter).catch(() => null);
        // Nixpacks recognises a Node project by its package.json; a lone server.cjs has no build plan.
        await writeOwnFile(path.join(sourceDir, "package.json"), JSON.stringify({ name: serviceName, private: true, scripts: { start: "node server.cjs" } }, null, 2)).catch(() => null);
      }

      // Clean rebuild: purge build artifacts and caches for every strategy (Docker/Nixpacks also get --no-cache)
      if (options.cleanBuild) {
        log(`Clean rebuild requested — purging cached build artifacts and dependencies`);
        for (const rel of CLEAN_BUILD_PURGE_PATHS) {
          const target = path.join(sourceDir, rel);
          const exists = await fs.stat(target).then(() => true, () => false);
          if (!exists) continue;
          await fs.rm(target, { recursive: true, force: true }).catch(() => null);
          log(`Purged ${target}`);
        }
      }

      // Step 3: Determine build strategy (Dockerfile → Syncbay stack template → Nixpacks → native process)
      const dockerfilePath = (() => {
        const candidate = path.resolve(sourceDir, (options.dockerfile || "Dockerfile").replace(/^\/+/, ""));
        const root = path.resolve(sourceDir);
        return candidate === root || candidate.startsWith(root + path.sep) ? candidate : path.join(root, "Dockerfile");
      })();

      const hasDockerfile = await this.executor.fileExists(dockerfilePath);
      const isMockExecutor = !(this.executor instanceof DefaultPipelineExecutor);
      const hasDocker = isMockExecutor || (await this.executor.execute("docker info")).exitCode === 0;
      const hasNixpacks = isMockExecutor || (await this.executor.execute("nixpacks --version")).exitCode === 0;
      if (hasDocker && !isMockExecutor) {
        // BuildKit (Docker CLI 23+ default, required by Nixpacks) needs the buildx plugin; install it if missing.
        await ensureBuildx((line) => log(line.replace(/^\[runner-daemon\] /, "")));
      }

      const builder = builderPreference(options.environmentVariables);
      if (builder.invalid !== undefined) {
        log(`[pipeline:warn] ${builder.source}="${builder.invalid}" is not a builder (auto, template, nixpacks, dockerfile); using auto`);
      }
      stack = provisionedStarter ? null : detectStack(stackFilesFor(sourceDir));
      const forced = builder.preference === "auto" ? "" : ` (${builder.source}=${builder.preference})`;
      let chosen: BuildStrategy | null = null;
      const prebuilt = options.prebuiltImage ? parsePrebuiltImageRef(options.prebuiltImage) : null;
      const tarball = options.prebuiltTarball ? validateTarballInput(options.prebuiltTarball) : null;
      if (builder.preference !== "auto" && !hasDocker) {
        throw new PipelineStepError(`${builder.source}=${builder.preference} needs Docker, which is not available on this runner`, 1);
      }
      if (prebuilt || tarball) {
        if (!hasDocker) throw new PipelineStepError("Prebuilt deployment needs Docker, which is not available on this runner", 1);
        chosen = tarball ? "prebuilt-tarball" : "prebuilt";
      }
      switch (prebuilt || tarball ? "auto" : builder.preference) {
        case "dockerfile":
          if (!hasDockerfile) throw new PipelineStepError(`${builder.source}=dockerfile, but there is no Dockerfile at ${dockerfilePath}`, 1);
          chosen = "dockerfile";
          break;
        case "template":
          if (!stack) {
            throw new PipelineStepError(
              `${builder.source}=template, but no supported stack was detected in ${sourceDir} (Node.js, static sites, Python, Go, Rust, PHP, Java, Ruby, Deno, Bun). Add a Dockerfile or use SYNCBAY_BUILDER=nixpacks.`,
              1
            );
          }
          chosen = "template";
          break;
        case "nixpacks":
          if (!hasNixpacks) throw new PipelineStepError(`${builder.source}=nixpacks, but Nixpacks is not installed on this runner`, 1);
          chosen = "nixpacks";
          break;
        default:
          if (!prebuilt && !tarball) chosen = !hasDocker ? null : hasDockerfile ? "dockerfile" : stack ? "template" : hasNixpacks ? "nixpacks" : null;
      }
      if (!chosen && stack) log(`Detected ${describeStack(stack)} from ${stack.reason}, but Docker is not available on this runner; running it as a native process`);
      // A customer repository is never run unsandboxed on a host that has Docker: with no Dockerfile,
      // no recognised stack and no Nixpacks there is nothing safe to build, so say what is missing.
      if (!chosen && hasDocker && !isMockExecutor && options.repoUrl) {
        throw new PipelineStepError(
          `No supported stack was detected in ${options.rootDir ? `"${options.rootDir}"` : "the repository root"}. Syncbay builds Node.js (needs a package.json), static sites (index.html), Python, Go, Rust, PHP, Java, Ruby, Deno and Bun projects; add a Dockerfile for anything else, or check the service's root directory.`,
          1
        );
      }

      if (chosen) {
        strategy = chosen;
        const label = chosen === "prebuilt" ? "Prebuilt image" : chosen === "prebuilt-tarball" ? "Prebuilt tarball" : chosen === "dockerfile" ? "Docker" : chosen === "template" ? `Syncbay ${stack!.id} template` : "Nixpacks";
        const appEnv = await runtimeEnv("docker");
        // Without an explicit service port, a template image listens on its stack's conventional port.
        const appPort = chosen === "template" && !options.targetPort ? stack!.port : targetPort;

        // Values travel in the CLI's process environment (`-e KEY`, `--env KEY`), never on the
        // command line, so they cannot inject shell syntax and are not written to the build log.
        let buildCmd: string;
        let buildProcEnv: Record<string, string> = {};
        const cleanupAfterBuild: string[] = [];
        // BuildKit local disk cache, on by default (RUNNER_BUILDX_CACHE=false disables; clean
        // rebuilds bypass it). Per-service directory under RUNNER_BUILDX_CACHE_DIR (default
        // ~/.syncbay/buildcache); mode=min exports only the final layers — mode=max rewrites the
        // whole cache every build, which is slower than the build on a micro's disk.
        // Placeholders resolved just before an actual build (artifact reuse skips both):
        // local cache export needs a docker-container builder, ensured lazily below.
        let buildxLocalCacheArgs = "";
        const buildPrefix = "__SYNCBAY_BUILD_PREFIX__";
        const cacheArgsPlaceholder = "__SYNCBAY_CACHE_ARGS__";
        // A CA copy left by an earlier build that stopped before its cleanup (a fast redeploy reuses
        // the clone) must never reach an image, and a repo file of that name could be a symlink that
        // copyFile would write through. Remove whatever is there before any build.
        await fs.rm(path.join(sourceDir, BUILD_CA_FILE), { force: true }).catch(() => null);
        if (chosen === "prebuilt-tarball") {
          const appDir = path.join(sourceDir, "app");
          await fs.rm(appDir, { recursive: true, force: true }).catch(() => null);
          const ex = await downloadAndExtract(tarball!, appDir, log);
          log(`[tarball] extracted files=${ex.files} bytes=${ex.totalBytes}`);
          await writeOwnFile(path.join(sourceDir, "Dockerfile.syncbay-tarball"), `FROM node:${tarball!.nodeMajor}-bookworm-slim\nWORKDIR /app\nENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=${appPort}\nCOPY app/ ./\nUSER node\nEXPOSE ${appPort}\nCMD ["node", "server.js"]\n`);
          buildCmd = `${buildPrefix} -t ${imageTag} -f ${shq(path.join(sourceDir, "Dockerfile.syncbay-tarball"))} ${shq(sourceDir)}`;
        } else if (chosen === "prebuilt") {
          log(`[prebuilt] pull ${prebuilt!.ref}`);
          buildCmd = `docker pull ${prebuilt!.ref}`;
        } else if (chosen === "dockerfile") {
          log(`Dockerfile detected at ${dockerfilePath} — using Docker build strategy${forced}`);
          if (stack) log(`(Detected ${describeStack(stack)}; set SYNCBAY_BUILDER=template to build with the Syncbay ${stack.id} template instead)`);
          buildCmd = `${buildPrefix} -t ${imageTag} -f ${shq(dockerfilePath)}`;
          if (options.cleanBuild) buildCmd += " --no-cache";
          else buildCmd += ` --cache-from ${cacheTag}`;
          buildCmd += ` --build-arg BUILDKIT_INLINE_CACHE=1`;
          for (const flag of dockerBuildFlags()) buildCmd += ` ${flag}`;
          if (options.buildCommand) buildCmd += ` --build-arg BUILD_CMD=${shq(options.buildCommand)}`;
          buildCmd += cacheArgsPlaceholder;
          buildCmd += ` ${shq(sourceDir)}`;
        } else if (chosen === "template") {
          const tpl = stack!;
          log(`Detected ${describeStack(tpl)} from ${tpl.reason}; building with the Syncbay ${tpl.id} template${forced}`);
          for (const note of tpl.notes) log(`Hint: ${note}`);
          // A corporate / egress-proxy CA the build steps must trust (copied into the context, removed after the build).
          let extraCaCert = false;
          const caSource = (process.env.RUNNER_BUILD_CA_FILE || "").trim();
          if (caSource) {
            const caCopy = path.join(sourceDir, BUILD_CA_FILE);
            try {
              await writeOwnFile(caCopy, await fs.readFile(caSource));
              cleanupAfterBuild.push(caCopy);
              extraCaCert = true;
              log(`Build steps trust the CA certificates from RUNNER_BUILD_CA_FILE`);
            } catch (err: any) {
              log(`[pipeline:warn] RUNNER_BUILD_CA_FILE could not be read (${err?.code || err?.message || err}); building without it`);
            }
          }
          // Service variables reach build steps by name (values travel in the CLI's environment).
          const templateBuildEnv = containerEnv(appEnv);
          buildProcEnv = templateBuildEnv.env;
          const nodeVersion = /^v?(\d+)/.exec(appEnv.NODE_VERSION || appEnv.NIXPACKS_NODE_VERSION || "")?.[1];
          const generated = generateDockerfile(tpl, {
            buildCommand: options.buildCommand,
            startCommand: options.startCommand,
            port: appPort,
            nodeMajor: nodeVersion,
            extraCaCert,
            buildArgs: Object.keys(templateBuildEnv.env),
            cacheKey: workspaceKey,
            buildMemoryMb: buildMemoryMb(),
            buildCpus: os.cpus().length,
          });
          const generatedPath = path.join(sourceDir, GENERATED_DOCKERFILE);
          await writeOwnFile(generatedPath, generated);
          // BuildKit reads <Dockerfile>.dockerignore first, so the user's .dockerignore is never touched.
          const userIgnore = await readRepoFile(path.join(sourceDir, ".dockerignore"));
          await writeOwnFile(path.join(sourceDir, GENERATED_DOCKERIGNORE), generateDockerignore(tpl, userIgnore));
          log(`Generated ${GENERATED_DOCKERFILE}: ${(generated.match(/^FROM \S+/gm) || []).map((l) => l.slice(5)).join(" → ")}`);
          buildCmd = `${buildPrefix} -t ${imageTag} -f ${shq(generatedPath)}`;
          if (options.cleanBuild) buildCmd += " --no-cache";
          else buildCmd += ` --cache-from ${cacheTag}`;
          buildCmd += ` --build-arg BUILDKIT_INLINE_CACHE=1`;
          for (const flag of dockerBuildFlags()) buildCmd += ` ${flag}`;
          for (const name of Object.keys(templateBuildEnv.env)) buildCmd += ` --build-arg ${name}`;
          buildCmd += cacheArgsPlaceholder;
          buildCmd += ` ${shq(sourceDir)}`;
        } else {
          log(`Using Nixpacks automated runtime detection & Docker containerization${forced}`);
          const nixEnv = containerEnv(appEnv);
          buildProcEnv = nixEnv.env;
          buildCmd = `nixpacks build ${shq(sourceDir)} --name ${imageTag}`;
          if (options.cleanBuild) buildCmd += " --no-cache";
          if (options.buildCommand) buildCmd += ` --build-cmd ${shq(options.buildCommand)}`;
          if (options.startCommand) buildCmd += ` --start-cmd ${shq(options.startCommand)}`;
          if (nixEnv.nixpacksFlags.length > 0) buildCmd += ` ${nixEnv.nixpacksFlags.join(" ")}`;

          // Nixpacks would pick Node 18 (end-of-life) for a project that pins nothing.
          const pkg = await readRepoFile(path.join(sourceDir, "package.json")).then((t) => (t ? JSON.parse(t) : null)).catch(() => null);
          const nodeMajor = pickNodeVersion({
            packageJson: pkg,
            hasNvmrc: await this.executor.fileExists(path.join(sourceDir, ".nvmrc")),
            nodeVersionFile: await readRepoFile(path.join(sourceDir, ".node-version")),
            userEnv: appEnv,
            fallback: process.env.RUNNER_DEFAULT_NODE_VERSION,
          });
          if (nodeMajor && /^\d+$/.test(nodeMajor)) {
            buildCmd += ` --env NIXPACKS_NODE_VERSION=${nodeMajor}`;
            log(`Building with Node ${nodeMajor} (set NIXPACKS_NODE_VERSION or engines.node to choose another version)`);
          }
        }

        // Artifact reuse: the same commit (or the same build, on a fast redeploy) already has an
        // image on this runner — retag and launch it instead of rebuilding. Clean rebuilds and
        // custom build commands always build (their inputs are not just the commit).
        const reusableTag =
          chosen !== "prebuilt" && chosen !== "prebuilt-tarball" && !options.cleanBuild && !options.buildCommand && chosen !== "nixpacks"
            ? (await this.executor.execute(`docker image inspect ${imageTag}`)).exitCode === 0
              ? imageTag
              : commitTag && (await this.executor.execute(`docker image inspect ${commitTag}`)).exitCode === 0
                ? commitTag
                : null
            : null;
        let buildRes: PipelineCommandResult;
        const buildStartedAt = Date.now();
        if (reusableTag) {
          log(`Reusing existing image ${reusableTag} for this commit — skipping build`);
          if (reusableTag !== imageTag && /^[a-z0-9][a-z0-9._/-]*:[a-z0-9._-]+$/i.test(reusableTag) && /^[a-z0-9][a-z0-9._/-]*:[a-z0-9._-]+$/i.test(imageTag)) await this.executor.execute(`docker tag ${reusableTag} ${imageTag}`); // codeql[js/user-controlled-bypass] internal image tags, regex-validated
          buildRes = { stdout: "", stderr: "", exitCode: 0 };
          for (const file of cleanupAfterBuild) await fs.rm(file, { force: true }).catch(() => null);
        } else if (chosen === "prebuilt") {
          const admission = buildAdmission({ totalMemBytes: os.totalmem(), freeMemBytes: os.freemem(), load1: os.loadavg()[0], cpus: os.cpus().length });
          log(`[prebuilt] admission ${admission.admit ? "ok" : "pressure"}: ${admission.reason}`);
          buildRes = await this.executor.execute(buildCmd, { onLog: log, timeoutMs: 10 * 60_000, signal: options.signal });
          if (buildRes.exitCode === 0) {
            const insp = await this.executor.execute(`docker image inspect ${prebuilt!.ref} --format '{{json .}}'`);
            if (insp.exitCode !== 0) throw new PipelineStepError(`Prebuilt image inspect failed: ${tailText(insp.stderr || insp.stdout, 5)}`, insp.exitCode);
            let parsed: any; try { parsed = JSON.parse(insp.stdout.trim().split("\n").pop() || "{}"); } catch { throw new PipelineStepError("Prebuilt image inspect returned invalid JSON", 1); }
            const verified = verifyInspectedImage(prebuilt!, parsed);
            log(`[prebuilt] verify ok digest=${prebuilt!.digest} arch=${verified.architecture} sizeBytes=${verified.sizeBytes}`);
            const tagRes = await this.executor.execute(`docker tag ${prebuilt!.ref} ${imageTag}`);
            if (tagRes.exitCode !== 0) throw new PipelineStepError(`Prebuilt image tag failed: ${tailText(tagRes.stderr || tagRes.stdout, 5)}`, tagRes.exitCode);
          }
        } else {
          if (chosen !== "nixpacks" && process.env.RUNNER_BUILDX_CACHE !== "false") {
            const builder = await ensureContainerBuilder(this.executor, log);
            if (builder) {
              const cacheBaseDir = process.env.RUNNER_BUILDX_CACHE_DIR ?? path.join(os.homedir(), ".syncbay", "buildcache");
              const serviceCacheDir = path.join(cacheBaseDir, workspaceKey);
              if (!process.env.RUNNER_BUILDX_CACHE_S3_BUCKET) await fs.mkdir(serviceCacheDir, { recursive: true });
              const cache = buildxCacheArgs(workspaceKey, Boolean(options.cleanBuild), process.env, serviceCacheDir);
              buildxLocalCacheArgs = cache.args;
              if (cache.description) log(cache.description);
            }
            buildCmd = buildCmd.replace(buildPrefix, dockerBuildPrefix(builder));
          } else {
            buildCmd = buildCmd.replace(buildPrefix, "docker build");
          }
          buildCmd = buildCmd.replace(cacheArgsPlaceholder, buildxLocalCacheArgs);
          log(`Compiling container image: ${buildCmd}`);
          buildRes = await buildSlots
            .run(
              () =>
                this.executor.execute(buildCmd, {
                  cwd: sourceDir,
                  env: buildProcEnv as NodeJS.ProcessEnv,
                  onLog: log,
                  timeoutMs: buildTimeoutMs(),
                  signal: options.signal,
                }),
              (ahead) => log(`Waiting for a build slot (${ahead} build(s) ahead on this runner)`)
            )
            .finally(async () => {
              for (const file of cleanupAfterBuild) await fs.rm(file, { force: true }).catch(() => null);
            });
        }
        if (buildRes.exitCode !== 0 && isBuildKitWorkerClosed(`${buildRes.stdout}\n${buildRes.stderr}`) && buildCmd.startsWith("docker buildx build ")) {
          // Builder existed but its BuildKit worker connection was closed
          // (listing workers: ... is closed). Recreate it once, keeping cache
          // state, and retry the same build; if recovery fails, docker driver.
          log("[buildx] BuildKit worker closed; recreating builder and retrying build once");
          const recovered = await recoverContainerBuilder(this.executor, log);
          const retryCmd = recovered ? buildCmd : fallbackBuildCommand(buildCmd, buildxLocalCacheArgs);
          buildRes = await buildSlots.run(() =>
            this.executor.execute(retryCmd, {
              cwd: sourceDir,
              env: buildProcEnv as NodeJS.ProcessEnv,
              onLog: log,
              timeoutMs: buildTimeoutMs(),
              signal: options.signal,
            })
          );
        }
        if (buildRes.exitCode !== 0 && buildxLocalCacheArgs && isCacheExportUnsupported(`${buildRes.stdout}\n${buildRes.stderr}`)) {
          // Builder regressed to the docker driver between ensure and build: retry once
          // without local cache export instead of failing the deployment.
          log("[buildx] cache export unsupported by active builder; retrying with docker driver");
          buildRes = await buildSlots.run(() =>
            this.executor.execute(fallbackBuildCommand(buildCmd, buildxLocalCacheArgs), {
              cwd: sourceDir,
              env: buildProcEnv as NodeJS.ProcessEnv,
              onLog: log,
              timeoutMs: buildTimeoutMs(),
              signal: options.signal,
            })
          );
        }
        if (buildRes.exitCode !== 0) {
          // The cause is at the end of the output; the full log was already streamed line by line.
          const detail = tailText(`${buildRes.stdout}\n${buildRes.stderr}`) || `no output`;
          log(`[build:error] ${label} build failed (exit code ${buildRes.exitCode})`);
          // A template failure is not retried with Nixpacks (that would double the build time); say how to switch.
          const templateHint =
            chosen === "template"
              ? `\nThe generated Dockerfile is ${GENERATED_DOCKERFILE} in the build directory. ${
                  hasNixpacks ? "Set SYNCBAY_BUILDER=nixpacks to try Nixpacks, or add" : "Add"
                } a Dockerfile to the repository to build it your way.`
              : "";
          throw new PipelineStepError(
            withBuildToolHint(`${label} build failed (exit code ${buildRes.exitCode}). Last output:\n${detail}${templateHint}`),
            buildRes.exitCode
          );
        }
        log(`${label} build succeeded for image ${imageTag} in ${((Date.now() - buildStartedAt) / 1000).toFixed(1)}s`);
        // Update the per-service cache tag (next build's --cache-from) and the commit tag
        // (artifact reuse for redeploys of this commit).
        if (chosen !== "nixpacks" && chosen !== "prebuilt" && chosen !== "prebuilt-tarball") {
          await this.executor.execute(`docker tag ${imageTag} ${cacheTag}`).catch(() => null);
          if (commitTag && commitTag !== imageTag) await this.executor.execute(`docker tag ${imageTag} ${commitTag}`).catch(() => null);
        }

        assignedPort = await this.portManager.allocatePort(options.serviceId, jobId);
        log(`Assigned dynamic host port: ${assignedPort} (target container port: ${appPort})`);

        // A Dockerfile image gets a custom start command as its CMD; Nixpacks and template images
        // already have it baked in (Nixpacks' bash entrypoint would also mis-parse extra arguments).
        const startArgs = (chosen === "dockerfile" || chosen === "prebuilt" || chosen === "prebuilt-tarball") && options.startCommand ? ` sh -c ${shq(options.startCommand)}` : "";
        // Per-service Docker network: isolates this service's containers from other tenants.
        const svcNetworkName = options.serviceId ? `syncbay-svc-${options.serviceId}` : null;
        if (svcNetworkName) {
          await this.executor.execute(`docker network create --driver bridge ${svcNetworkName}`).catch(() => null);
        }
        // Stock-nginx customer images need entrypoint caps (see container-hardening);
        // detect from the built image config, never from the service name/stack guess.
        let nginxRootCaps = false;
        try {
          const insp = await this.executor.execute(`docker image inspect ${imageTag} --format '{{json .Config}}'`);
          if (insp.exitCode === 0) {
            const cfg = JSON.parse(insp.stdout.trim().split("\n").pop() || "{}");
            nginxRootCaps = imageRunsRootNginx(cfg);
            if (nginxRootCaps) log("[launch] stock nginx image running as root: adding SETGID/SETUID/CHOWN/NET_BIND_SERVICE/DAC_OVERRIDE/FOWNER so its entrypoint envsubst + worker setgid can run under cap-drop=ALL");
          }
        } catch { /* inspect is best-effort; default hardening stands */ }
        dockerLaunch = async (appPort: number, name: string = containerName, hostPort: number = assignedPort!) => {
          const runEnv = containerEnv(appEnv, { PORT: String(appPort) }, { HOST: "0.0.0.0" });
          const networkFlag = svcNetworkName ? `--network ${svcNetworkName}` : "";
          const runCmd = `docker run -d --name ${name} --label syncbay.app-job=${appJobLabel} --restart unless-stopped ${containerHardeningFlags(process.env, { instanceType: options.instanceType, tierEnforcement: options.tierEnforcement, tierGrandfathered: options.tierGrandfathered, hostMemoryMb: Math.floor(os.totalmem() / (1024 * 1024)), onLog: log }, { nginxRootCaps })} -p 127.0.0.1:{{PORT}}:${appPort} ${networkFlag} ${dockerVolumeFlags(options.volumes)} ${runEnv.dockerFlags.join(" ")} ${imageTag}${startArgs}`
            .replace(/\s+/g, " ")
            .trim();
          log(`Launching application container: ${runCmd.replace("{{PORT}}", String(hostPort))}`);
          await this.executor.execute(`docker rm -f ${name}`).catch(() => null);
          const runRes = await this.executor.execute(runCmd.replace("{{PORT}}", String(hostPort)), { env: runEnv.env as NodeJS.ProcessEnv });
          if (runRes.exitCode !== 0) {
            // A failed `docker run` (port taken, bad flag) leaves a container in "Created" behind.
            await this.executor.execute(`docker rm -f ${name}`).catch(() => null);
            throw new PipelineStepError(`Docker run failed: ${tailText(runRes.stderr || runRes.stdout, 10)}`, runRes.exitCode);
          }
          const id = runRes.stdout.trim().split("\n").pop() || name;
          this.rememberLaunch(id, {
            kind: "docker",
            jobId,
            serviceId: options.serviceId,
            containerName: name,
            port: hostPort,
            runCmd,
            env: runEnv.env as NodeJS.ProcessEnv,
            healthPath: options.healthCheckPath || "/health",
          });
          this.activeProcessPorts.set(id, hostPort);
          if (name === containerName) this.activeProcessPorts.set(jobId, hostPort);
          log(`Container launched successfully with ID: ${id}`);
          return id;
        };
        containerPort = appPort;
        for (let i = 1; i < 8; i++) await this.executor.execute(`docker rm -f ${replicaContainerName(containerName, i)}`).catch(() => null);
        containerId = await dockerLaunch(containerPort);
      } else {
        // Containerless native process execution mode (Termux / Linux host without Docker daemon).
        // Customer code runs unsandboxed on the host, so in production this
        // is gated off unless the operator opts in (single-tenant hosts).
        if (!nativeExecutionAllowed()) {
          throw new PipelineStepError(
            "Docker is not available on this runner and native host-process execution is disabled in production. Install/start Docker, or set RUNNER_ALLOW_NATIVE=true only on a single-tenant host.",
            1
          );
        }
        strategy = "nixpacks";
        log(`Native process execution strategy activated for ${serviceName}`);

        const pkgPath = path.join(sourceDir, "package.json");
        const packageJsonExists = await this.executor.fileExists(pkgPath);

        // Prepend node_modules/.bin to PATH so that locally-installed binaries
        // (next, vite, tsc, etc.) are discoverable when running build/start commands
        const nmBin = path.join(sourceDir, "node_modules", ".bin");
        const currentPath = process.env.PATH || "/usr/bin:/bin";
        const processEnv = await runtimeEnv("process");
        const execEnv: NodeJS.ProcessEnv = stripRunnerSecretEnv({
          ...hostEnvForApps(),
          ...processEnv,
          NODE_ENV: (processEnv.NODE_ENV as any) || "production",
          PATH: `${nmBin}:${currentPath}`,
        });

        if (packageJsonExists) {
          // Install dependencies first if not already present
          const hasNodeModules = await this.executor.fileExists(path.join(sourceDir, "node_modules"));
          if (!hasNodeModules) {
            let installCmd = "npm install --no-audit --prefer-offline --include=dev";
            if (await this.executor.fileExists(path.join(sourceDir, "pnpm-lock.yaml"))) {
              installCmd = "pnpm install --prefer-offline || npm install --no-audit --prefer-offline --include=dev";
            } else if (await this.executor.fileExists(path.join(sourceDir, "yarn.lock"))) {
              installCmd = "yarn install --prefer-offline || npm install --no-audit --prefer-offline --include=dev";
            }
            log(`Installing dependencies via: ${installCmd}`);
            const iRes = await this.executor.execute(installCmd, { cwd: sourceDir, env: execEnv, replaceEnv: true, onLog: log });
            if (iRes.exitCode !== 0) {
              const errMsg = iRes.stderr || iRes.stdout || `Exit code ${iRes.exitCode}`;
              log(`[build:error] Dependency installation failed: ${errMsg}`);
              if (!options.buildCommand) {
                try {
                  const pkgContent = JSON.parse((await readRepoFile(pkgPath)) ?? "null");
                  if (pkgContent.scripts?.build) {
                    throw new PipelineStepError(`Dependency installation failed: ${errMsg}`, iRes.exitCode);
                  }
                } catch (e: any) {
                  if (e.message?.includes("Dependency installation failed")) throw e;
                }
              }
            }
          }

          if (options.buildCommand) {
            log(`Compiling application with custom build command: ${options.buildCommand}`);
            const bRes = await this.executor.execute(options.buildCommand, { cwd: sourceDir, env: execEnv, replaceEnv: true, onLog: log });
            if (bRes.exitCode !== 0) {
              const errMsg = bRes.stderr || bRes.stdout || `Build command exited with code ${bRes.exitCode}`;
              log(`[build:error] ${errMsg}`);
              throw new PipelineStepError(`Build command failed: ${errMsg}`, bRes.exitCode);
            }
          } else {
            try {
              const pkgContent = JSON.parse((await readRepoFile(pkgPath)) ?? "null");
              if (pkgContent.scripts?.build) {
                log(`Running npm run build...`);
                const bRes = await this.executor.execute("npm run build", { cwd: sourceDir, env: execEnv, replaceEnv: true, onLog: log });
                if (bRes.exitCode !== 0) {
                  const errMsg = bRes.stderr || bRes.stdout || `npm run build exited with code ${bRes.exitCode}`;
                  log(`[build:error] ${errMsg}`);
                  throw new PipelineStepError(`npm run build failed: ${errMsg}`, bRes.exitCode);
                }
              }
            } catch (err: any) {
              if (err.message?.includes("npm run build failed")) throw err;
            }
          }
        } else if (options.buildCommand) {
          log(`Compiling application with custom build command: ${options.buildCommand}`);
          const bRes = await this.executor.execute(options.buildCommand, { cwd: sourceDir, env: execEnv, replaceEnv: true, onLog: log });
          if (bRes.exitCode !== 0) {
            const errMsg = bRes.stderr || bRes.stdout || `Build command exited with code ${bRes.exitCode}`;
            log(`[build:error] ${errMsg}`);
            throw new PipelineStepError(`Build command failed: ${errMsg}`, bRes.exitCode);
          }
        }

        assignedPort = await this.portManager.allocatePort(options.serviceId, jobId);
        log(`Assigned dynamic host port: ${assignedPort} (target container port: ${targetPort})`);

        let runCmd = options.startCommand;
        if (!runCmd && packageJsonExists) {
          try {
            const pkgContent = JSON.parse((await readRepoFile(pkgPath)) ?? "null");
            if (pkgContent.scripts?.start) {
              runCmd = "npm start";
            } else if (pkgContent.main && (await this.executor.fileExists(path.join(sourceDir, pkgContent.main)))) {
              runCmd = `node "${pkgContent.main}"`;
            }
          } catch {}
        }

        if (!runCmd) {
          const candidateFiles = [
            path.join(".next", "standalone", "server.js"),
            "server.js",
            "server.cjs",
            "server.mjs",
            "index.js",
            "index.cjs",
            "index.mjs",
            "app.js",
            "main.js",
            path.join("src", "server.js"),
            path.join("src", "index.js"),
            path.join("src", "app.js"),
            path.join("dist", "server.js"),
            path.join("dist", "index.js"),
            path.join("build", "server.js"),
            path.join("build", "index.js"),
          ];

          for (const cand of candidateFiles) {
            if (await this.executor.fileExists(path.join(sourceDir, cand))) {
              runCmd = `node "${cand}"`;
              break;
            }
          }
        }

        if (!runCmd) {
          const pyCandidates = ["app.py", "main.py", "server.py", "wsgi.py"];
          for (const py of pyCandidates) {
            if (await this.executor.fileExists(path.join(sourceDir, py))) {
              runCmd = `python3 "${py}"`;
              break;
            }
          }
        }

        if (!runCmd) {
          // Static web site / compiled frontend detection (compiled bundles in dist/build/out MUST take priority over raw uncompiled source)
          const staticDirs = [
            path.join(sourceDir, "dist"),
            path.join(sourceDir, "build"),
            path.join(sourceDir, "out"),
            path.join(sourceDir, "public"),
            sourceDir,
          ];
          for (const sDir of staticDirs) {
            if (await this.executor.fileExists(path.join(sDir, "index.html"))) {
              const staticServerFile = path.join(baseWorkDir, "_syncbay_static_server.cjs");
              const staticServerCode = `const http = require("http");
const fs = require("fs");
const path = require("path");
const root = process.argv[2] || process.cwd();
const port = parseInt(process.env.PORT || "3000", 10);
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json"
};
const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "ok", port }));
  }
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  let safePath = path.resolve(root, "." + urlPath);
  if (safePath !== root && !safePath.startsWith(root + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
  if (fs.existsSync(safePath) && fs.statSync(safePath).isDirectory()) {
    safePath = path.join(safePath, "index.html");
  }
  if (!fs.existsSync(safePath)) {
    const fallback = path.join(root, "index.html");
    if (fs.existsSync(fallback)) safePath = fallback;
    else {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end("Not Found");
    }
  }
  const ext = path.extname(safePath).toLowerCase();
  res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
  fs.createReadStream(safePath).pipe(res);
});
server.listen(port, "0.0.0.0", () => {
  console.log("Static server running on port " + port);
});
`;
              await writeOwnFile(staticServerFile, staticServerCode).catch(() => null);
              runCmd = `node "${staticServerFile}" "${sDir}"`;
              break;
            }
          }
        }

        if (!runCmd) {
          if (await this.executor.fileExists(path.join(sourceDir, "server.js"))) {
            runCmd = "node server.js";
          } else if (options.repoUrl) {
            // Never report a customer repository as live with a placeholder page.
            throw new PipelineStepError(
              "Nothing to run in the repository: no start command, package.json start script, server/index file, Python entry point or index.html was found. Set a start command for the service or add a Dockerfile.",
              1
            );
          } else {
            // Provision fallback starter app
            const starter = `const http = require("http");
const port = parseInt(process.env.PORT || "${assignedPort}", 10);
const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "ok", service: "${serviceName}", port }));
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end("<!DOCTYPE html><html><body style='font-family:sans-serif;padding:2rem'><h1>🚀 Syncbay Application (${serviceName})</h1><p>Service active on port " + port + "</p></body></html>");
});
server.listen(port, "0.0.0.0");
`;
            await writeOwnFile(path.join(sourceDir, "server.cjs"), starter).catch(() => null);
            runCmd = "node server.cjs";
          }
        }

        log(`Launching application process: ${runCmd} with PORT=${assignedPort}`);
        const nativeVolumes = prepareNativeVolumes(options.volumes, sourceDir);
        for (const m of nativeVolumes.mounts) log(`Volume ${m.id} bound at ${m.hostPath} (mountPath ${m.mountPath})`);
        const childEnv: NodeJS.ProcessEnv = stripRunnerSecretEnv({
          ...hostEnvForApps(),
          ...processEnv,
          ...nativeVolumes.env,
          PATH: `${nmBin}:${currentPath}`,
          PORT: String(assignedPort),
          HTTP_PORT: String(assignedPort),
          SERVER_PORT: String(assignedPort),
          HOST: "0.0.0.0",
          NODE_ENV: "production",
        });

        // Authenticated tenant start command is the product function; isolated job process, secrets stripped.
        const child = spawn(runCmd, { // codeql[js/command-line-injection]
          cwd: sourceDir,
          env: childEnv,
          shell: true,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });

        const activeContainerId = `proc_${child.pid}`;
        containerId = activeContainerId;
        this.activeProcesses.set(activeContainerId, child);
        this.activeProcesses.set(jobId, child);
        this.activeProcessPorts.set(activeContainerId, assignedPort!);
        this.activeProcessPorts.set(jobId, assignedPort!);

        childExitCode = null;
        childErrorMsg = null;
        childStdioClosed = false;
        startupStderrLines.length = 0;

        child.on("error", (err: any) => {
          childErrorMsg = err?.message || String(err);
          log(`[app:error] Failed to launch process: ${childErrorMsg}`);
        });

        child.stdout?.on("data", (chunk: Buffer) => {
          for (const line of splitLines(chunk)) log(`[app:stdout] ${line}`);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          for (const line of splitLines(chunk)) {
            startupStderrLines.push(line);
            if (startupStderrLines.length > STARTUP_STDERR_LINES) startupStderrLines.shift();
            log(`[app:stderr] ${line}`);
          }
        });
        child.on("close", () => {
          childStdioClosed = true;
        });
        child.on("exit", (code: number | null, signal: string | null) => {
          childExitCode = code !== null ? code : (signal ? 128 : 1);
          log(`[app] Process ${activeContainerId} exited with code ${code ?? signal}`);
          this.activeProcesses.delete(activeContainerId);
          this.activeProcesses.delete(jobId);
          this.activeProcessPorts.delete(activeContainerId);
          this.activeProcessPorts.delete(jobId);
        });

        this.rememberLaunch(activeContainerId, {
          kind: "process",
          jobId,
          serviceId: options.serviceId,
          port: assignedPort!,
          runCmd,
          cwd: sourceDir,
          env: childEnv,
          healthPath: options.healthCheckPath || "/health",
        });
        log(`Application process launched with PID ${child.pid} (Instance: ${containerId})`);
      }

      // Step 6: Health Probe Verification
      const probePath = options.healthCheckPath || "/health";
      let probeUrl = `http://127.0.0.1:${assignedPort}${probePath}`;
      const timeoutMs = options.healthCheckTimeoutMs ?? healthTimeoutMs();
      const intervalMs = options.healthCheckIntervalMs ?? 300;
      let deadline = Date.now() + timeoutMs;
      // Only a real Docker container can be inspected (the mock executor answers "ok" to anything).
      const inspectable = Boolean(dockerLaunch) && !isMockExecutor;
      let launchedAt = Date.now();
      let lastInspect = 0;
      let remapped = false;
      let bindHint = "";

      log(`Probing health endpoint at ${probeUrl} (timeout: ${timeoutMs}ms)`);
      let isHealthy = false;

      while (Date.now() < deadline) {
        // If native child process died, fail fast without waiting for probe timeout
        if (containerId?.startsWith("proc_") && !this.activeProcesses.has(containerId)) {
          // 'exit' can fire before the last stderr chunk is read; wait briefly for stdio to drain.
          for (let i = 0; i < 10 && !childStdioClosed; i++) {
            await new Promise((r) => setTimeout(r, 50));
          }
          const exitCode = childExitCode ?? 1;
          const detail = childErrorMsg || (startupStderrLines.length > 0 ? startupStderrLines.join("\n") : `Process exited with code ${exitCode}`);
          log(`[build:error] Application crashed during startup (exit code ${exitCode}): ${detail}`);
          throw new PipelineStepError(`Application process terminated prematurely during startup (exit code ${exitCode}): ${detail}`, exitCode);
        }

        isHealthy = await this.executor.probeHealth(probeUrl, 1000);
        if (isHealthy) {
          log(`Health check passed on ${probeUrl} — application is healthy and responding`);
          break;
        }

        // Fallback probe to root path
        if (probePath !== "/") {
          const rootUrl = `http://127.0.0.1:${assignedPort}/`;
          if (await this.executor.probeHealth(rootUrl, 1000)) {
            isHealthy = true;
            log(`Health check passed on root fallback URL ${rootUrl}`);
            break;
          }
        }

        // If app bound to options.targetPort instead of dynamic port, detect it
        // (never when that port belongs to another instance, e.g. the previous deployment)
        if (!dockerLaunch && options.targetPort && options.targetPort !== assignedPort && !this.portManager.isPortAllocated(options.targetPort)) {
          const altProbeUrl = `http://127.0.0.1:${options.targetPort}${probePath}`;
          if (await this.executor.probeHealth(altProbeUrl, 500)) {
            isHealthy = true;
            log(`Detected application responding directly on target port ${options.targetPort}`);
            assignedPort = options.targetPort;
            break;
          }
        }

        if (inspectable && containerId && Date.now() - lastInspect > 2500) {
          lastInspect = Date.now();
          const state = await this.inspectContainer(containerId);
          if (state?.crashed) {
            const output = await this.containerLogs(containerId);
            const code = state.exitCode || 1;
            log(`[build:error] Application container exited during startup (exit code ${code})`);
            throw new PipelineStepError(`Application container exited during startup (exit code ${code}). Last output:\n${output || "(no output)"}`, code);
          }
          // Give the app a few seconds to open its port before looking for it elsewhere.
          if (state?.running && !remapped && Date.now() - launchedAt > 4000) {
            const found = await this.detectContainerPort(containerId, state, containerPort!);
            bindHint = found.hint;
            if (found.port && found.port !== containerPort) {
              log(`Application listens on port ${found.port}, not ${containerPort}; re-mapping host port ${assignedPort} → ${found.port}`);
              remapped = true;
              containerPort = found.port;
              containerId = await dockerLaunch!(containerPort);
              launchedAt = Date.now();
              deadline = Date.now() + timeoutMs;
              probeUrl = `http://127.0.0.1:${assignedPort}${probePath}`;
              continue;
            }
          }
        }

        await new Promise((r) => setTimeout(r, intervalMs));
      }

      if (!isHealthy) {
        let detail = childErrorMsg || (startupStderrLines.length > 0 ? startupStderrLines.join("\n") : "");
        if (inspectable && containerId) {
          const output = await this.containerLogs(containerId);
          detail = [bindHint, output ? `Last container output:\n${output}` : ""].filter(Boolean).join("\n");
        }
        const errMsg = detail
          ? `Health check failed on port ${assignedPort}: no HTTP response within ${Math.round(timeoutMs / 1000)}s. ${detail}`
          : `Health check failed: application did not respond to HTTP probes on port ${assignedPort} within ${timeoutMs}ms`;
        log(`[build:error] ${errMsg}`);
        throw new Error(errMsg);
      }
      // Prebuilt replicas: identical containers from the same digest/checksum
      // artifact. A replica that fails its probe is dropped (degraded), the
      // healthy primary still promotes; volumes force single-instance.
      const desiredReplicas = clampReplicas(options.replicas, chosen === "prebuilt" || chosen === "prebuilt-tarball");
      if (desiredReplicas > 1 && dockerLaunch && containerPort) {
        if (options.volumes?.length) {
          log("[replicas] service has volumes; running a single instance (shared-volume replicas are unsafe)");
        } else {
          for (let i = 1; i < desiredReplicas; i++) {
            const name = replicaContainerName(containerName, i);
            let port: number | undefined;
            try {
              port = await this.portManager.allocatePort(options.serviceId, `${jobId}-r${i + 1}`);
              const id = await dockerLaunch(containerPort, name, port);
              let ok = false;
              const replicaDeadline = Date.now() + Math.min(timeoutMs, 60_000);
              while (Date.now() < replicaDeadline && !ok) {
                ok = await this.executor.probeHealth(`http://127.0.0.1:${port}${probePath}`, 1000) ||
                  (probePath !== "/" && await this.executor.probeHealth(`http://127.0.0.1:${port}/`, 1000));
                if (!ok) await new Promise((r) => setTimeout(r, intervalMs));
              }
              if (!ok) throw new Error(`replica ${name} health check failed on port ${port}`);
              replicaPorts.push(port);
              log(`[replicas] replica ${i + 1}/${desiredReplicas} healthy: ${name} (${id.slice(0, 12)}) on port ${port}`);
            } catch (err: any) {
              log(`[replicas] replica ${name} dropped: ${err?.message || err}`);
              await this.executor.execute(`docker rm -f ${name}`).catch(() => null);
              if (port !== undefined) this.portManager.releasePort(port);
            }
          }
        }
      }
      const durationMs = Date.now() - startTime;
      log(`Pipeline execution finished successfully in ${(durationMs / 1000).toFixed(2)}s`);

      // Simulated means "no real process was started" — decided by the executor, not by the host env.
      const isSimulated = !(this.executor instanceof DefaultPipelineExecutor);

      return {
        success: true,
        jobId,
        strategy,
        stack: stackTag(stack),
        containerId,
        assignedPort,
        replicaPorts,
        containerPort,
        imageTag,
        logs,
        durationMs,
        exitCode: 0,
        simulated: isSimulated,
      };
    } catch (err: any) {
      const durationMs = Date.now() - startTime;
      const errMsg = redactSecrets(err.message || String(err));
      const exitCode = err instanceof PipelineStepError ? err.exitCode : (childExitCode ?? 1);
      log(`Pipeline failed (exit code ${exitCode}): ${errMsg}`);

      // Cleanup allocated port on failure
      if (assignedPort !== undefined) {
        this.portManager.releasePort(assignedPort);
      }
      for (const port of replicaPorts) this.portManager.releasePort(port);

      // Cleanup failed container if running
      if (containerId) {
        await this.stopContainer(containerId).catch(() => null);
      }

      return {
        success: false,
        jobId,
        strategy,
        stack: stackTag(stack),
        containerId,
        assignedPort,
        imageTag,
        logs,
        durationMs,
        error: errMsg,
        exitCode,
      };
    }
  }
}


