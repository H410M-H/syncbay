/**
 * BuildKit builder selection.
 *
 * The default `docker` driver cannot export local cache
 * ("Cache export is not supported for the docker driver"), which broke every
 * build once local cache export was enabled by default. A `docker-container`
 * builder supports --cache-from/--cache-to type=local and, with --load,
 * loads the resulting image into the host Docker daemon for `docker run`.
 * If the container builder cannot be created/inspected (old Docker, no
 * socket permission, restricted host), builds fall back to the plain docker
 * driver without local cache export instead of failing.
 *
 * On small hosts (<= 2.5 GiB RAM, or RUNNER_BUILDX_CAPS=true) the builder
 * container itself is capped so a build cannot starve the daemon, the apps
 * it serves, or /health: 512 MiB RAM on a 1 GiB micro (1536 MiB at 2-2.5 GiB),
 * twice that RAM+swap, a CPU quota that
 * leaves headroom for the host, and BuildKit max-parallelism=1. The caps are
 * fingerprinted into the builder's driver options; an existing builder whose
 * fingerprint has drifted (created before caps, or caps changed via env) is
 * recreated with --keep-state so its cache volume survives.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface BuilderExecutor {
  execute(command: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
}

export const DEFAULT_BUILDER_NAME = "syncbay-builder";

/** Driver-option env key carrying the caps fingerprint (visible in `docker buildx inspect`). */
export const BUILDER_CAPS_ENV_KEY = "SYNCBAY_BUILDER_CAPS";

export function builderName(env: NodeJS.ProcessEnv = process.env): string {
  const name = (env.RUNNER_BUILDX_BUILDER || "").trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) ? name : DEFAULT_BUILDER_NAME;
}

/** True when `docker buildx inspect` output describes a docker-container builder. */
export function isContainerBuilder(inspectOutput: string): boolean {
  return /Driver:\s*docker-container\b/.test(inspectOutput);
}

/** True when bootstrapped inspect output has at least one running BuildKit node/worker. */
export function hasRunningBuilderWorker(inspectOutput: string): boolean {
  return /^\s*Status:\s*running\b/im.test(inspectOutput);
}

/**
 * BuildKit's dead-worker failure (deployment cmya1hvq): the builder container
 * exists and plain `inspect` succeeds, but its worker connection is closed,
 * so the build dies while listing workers. This is recoverable by recreating
 * the builder (keeping cache state), unlike a Dockerfile/build error.
 */
export function isBuildKitWorkerClosed(output: string): boolean {
  return /listing workers[^\n]*\bclosed\b|failed to list workers|worker[^\n]*\bis closed\b|buildkit[^\n]*\bclosed\b/i.test(output);
}

export interface BuilderCaps {
  enabled: boolean;
  memoryMb: number;
  /** RAM+swap ceiling (docker memory-swap semantics), always >= memoryMb. */
  memorySwapMb: number;
  /** CPUs the builder may use; the remainder is headroom for daemon/apps/health. */
  cpuLimit: number;
  cpuQuota: number;
  cpuPeriod: number;
  maxParallelism: number;
  /** Short hash of every cap; empty when caps are disabled. */
  fingerprint: string;
}

function envNumber(env: NodeJS.ProcessEnv, name: string): number | null {
  const raw = (env[name] || "").trim();
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Builder resource caps for this host. Defaults target a micro runner:
 * memory 512m on a 1 GiB host (1536m at 2-2.5 GiB), memory-swap twice the
 * memory, CPU quota leaving 0.5 CPU of headroom
 * (0.8 of a single CPU), max-parallelism 1. Every value is env-overridable
 * and validated/clamped so a typo cannot uncap the builder or make
 * memory-swap smaller than memory (which Docker rejects).
 */
export function builderCaps(
  env: NodeJS.ProcessEnv = process.env,
  host: { totalMemBytes?: number; cpus?: number } = {}
): BuilderCaps {
  const totalMemBytes = host.totalMemBytes ?? os.totalmem();
  const cpus = Math.max(1, Math.floor(host.cpus ?? os.cpus().length) || 1);
  const toggle = (env.RUNNER_BUILDX_CAPS || "").trim().toLowerCase();
  const enabled = toggle === "true" ? true : toggle === "false" ? false : totalMemBytes <= 2.5 * 1024 ** 3;
  // Host is ~913 MiB usable: builder + runner + Caddy + tenant + DB must
  // coexist. 896m let one build OOM the whole host (2026-12-30, free=39MB,
  // runner offline). 512m ceiling + swap keeps >=400MB for serving/health;
  // heavy builds should use prebuilt tarball/image, not on-host build.
  const defaultMemoryMb = totalMemBytes <= 1.5 * 1024 ** 3 ? 512 : 1536;
  const memoryMb = Math.floor(clamp(envNumber(env, "RUNNER_BUILDX_MEMORY_MB") ?? defaultMemoryMb, 256, 8192));
  const memorySwapMb = Math.floor(clamp(envNumber(env, "RUNNER_BUILDX_MEMORY_SWAP_MB") ?? memoryMb * 2, memoryMb, 16384));
  const defaultCpuLimit = cpus <= 1 ? 0.8 : cpus - 0.5;
  const cpuLimit = Math.round(clamp(envNumber(env, "RUNNER_BUILDX_CPU_LIMIT") ?? defaultCpuLimit, 0.25, cpus) * 100) / 100;
  const cpuPeriod = 100_000;
  const cpuQuota = Math.max(1, Math.round(cpuLimit * cpuPeriod));
  const maxParallelism = Math.floor(clamp(envNumber(env, "RUNNER_BUILDX_MAX_PARALLELISM") ?? 1, 1, 16));
  const fingerprint = enabled
    ? crypto
        .createHash("sha256")
        .update(JSON.stringify(["v1", "network=host", memoryMb, memorySwapMb, cpuQuota, cpuPeriod, maxParallelism]))
        .digest("hex")
        .slice(0, 16)
    : "";
  return { enabled, memoryMb, memorySwapMb, cpuLimit, cpuQuota, cpuPeriod, maxParallelism, fingerprint };
}

/** buildkitd.toml limiting parallel build steps inside the builder. */
export function buildkitdConfig(caps: BuilderCaps): string {
  return `# Generated by Syncbay: one build step at a time on a small runner.\n[worker.oci]\n  max-parallelism = ${caps.maxParallelism}\n`;
}

/** Fingerprint recorded on an existing builder, from `docker buildx inspect` driver options. */
export function builderFingerprintFromInspect(inspectOutput: string): string | null {
  const match = inspectOutput.match(new RegExp(`env\\.${BUILDER_CAPS_ENV_KEY}="?([0-9a-f]{8,64})"?`));
  return match ? match[1] : null;
}

const shq = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** `docker buildx create` command for the capped (or plain) container builder. */
export function builderCreateCommand(name: string, caps: BuilderCaps, configPath?: string | null): string {
  const base = `docker buildx create --name ${name} --driver docker-container --driver-opt network=host`;
  if (!caps.enabled) return base;
  const opts = [
    `--driver-opt memory=${caps.memoryMb}m`,
    `--driver-opt memory-swap=${caps.memorySwapMb}m`,
    `--driver-opt cpu-quota=${caps.cpuQuota}`,
    `--driver-opt cpu-period=${caps.cpuPeriod}`,
    `--driver-opt env.${BUILDER_CAPS_ENV_KEY}=${caps.fingerprint}`,
  ];
  if (configPath) opts.push(`--buildkitd-config ${shq(configPath)}`);
  return `${base} ${opts.join(" ")}`;
}

/** Writes the buildkitd config buildx reads at create time; null when the tmp dir is unwritable. */
function writeBuildkitdConfig(name: string, caps: BuilderCaps, log: (line: string) => void): string | null {
  try {
    const file = path.join(os.tmpdir(), `syncbay-buildkitd-${name}.toml`);
    fs.writeFileSync(file, buildkitdConfig(caps), { mode: 0o600 });
    return file;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    log(`[buildx] could not write buildkitd config (${detail}); max-parallelism cap not applied`);
    return null;
  }
}

/**
 * Builders whose capped creation already failed in this process (old Docker
 * rejecting a driver option): do not churn through rm/recreate on every
 * build; the uncapped builder keeps serving until the daemon restarts.
 */
const capsRejected = new Set<string>();

async function removeBuilder(executor: BuilderExecutor, name: string): Promise<void> {
  const removed = await executor.execute(`docker buildx rm --keep-state ${name}`).catch(() => null);
  if (removed?.exitCode !== 0) await executor.execute(`docker buildx rm ${name}`).catch(() => null);
}

async function probeBuilderWorkers(
  executor: BuilderExecutor,
  name: string
): Promise<{ ok: boolean; output: string }> {
  const probe = await executor.execute(`docker buildx inspect --bootstrap ${name}`).catch(() => null);
  const output = probe ? `${probe.stdout}\n${probe.stderr}` : "";
  return {
    ok: probe?.exitCode === 0 && isContainerBuilder(output) && hasRunningBuilderWorker(output) && !isBuildKitWorkerClosed(output),
    output,
  };
}

/**
 * Ensure the named docker-container builder exists, capped on small hosts.
 * Returns the builder name on success, or null when the caller should fall
 * back to the docker driver.
 */
export async function ensureContainerBuilder(
  executor: BuilderExecutor,
  log: (line: string) => void = () => {},
  env: NodeJS.ProcessEnv = process.env,
  host: { totalMemBytes?: number; cpus?: number } = {}
): Promise<string | null> {
  if (env.RUNNER_BUILDX_CONTAINER_BUILDER === "false") return null;
  const name = builderName(env);
  const caps = builderCaps(env, host);
  const capsKey = `${name}:${caps.fingerprint}`;
  const version = await executor.execute("docker buildx version").catch(() => null);
  if (version?.exitCode !== 0) {
    log("[buildx] docker buildx version failed; falling back to docker driver without local cache export");
    return null;
  }
  log(`[buildx] ${(version.stdout || version.stderr).trim().split("\n")[0]}`);

  const createAndVerify = async (): Promise<string | null> => {
    const configPath = caps.enabled ? writeBuildkitdConfig(name, caps, log) : null;
    let created = await executor.execute(builderCreateCommand(name, caps, configPath)).catch(() => null);
    if (created?.exitCode !== 0 && caps.enabled) {
      log(`[buildx] capped builder creation failed; retrying without resource caps`);
      capsRejected.add(capsKey);
      created = await executor
        .execute(builderCreateCommand(name, { ...caps, enabled: false, fingerprint: "" }))
        .catch(() => null);
    }
    if (created?.exitCode !== 0) {
      log(`[buildx] could not create docker-container builder "${name}"; falling back to docker driver without local cache export`);
      return null;
    }
    const probe = await probeBuilderWorkers(executor, name);
    if (!probe.ok) {
      log(`[buildx] builder "${name}" has no running BuildKit worker after create; falling back to docker driver`);
      return null;
    }
    log(
      caps.enabled && !capsRejected.has(capsKey)
        ? `[buildx] using docker-container builder "${name}" (--load, local cache, memory=${caps.memoryMb}m memory-swap=${caps.memorySwapMb}m cpu=${caps.cpuLimit} max-parallelism=${caps.maxParallelism}, worker running)`
        : `[buildx] using docker-container builder "${name}" (--load, local cache export/import, worker running)`
    );
    return name;
  };

  const inspect = await executor.execute(`docker buildx inspect ${name}`).catch(() => null);
  if (inspect?.exitCode === 0) {
    const output = `${inspect.stdout}\n${inspect.stderr}`;
    if (isContainerBuilder(output)) {
      const capsCurrent = !caps.enabled || capsRejected.has(capsKey) || builderFingerprintFromInspect(output) === caps.fingerprint;
      if (capsCurrent) {
        const probe = await probeBuilderWorkers(executor, name);
        if (probe.ok) return name;
        log(`[buildx] builder "${name}" worker probe failed (closed/no running worker); recreating it, keeping its cache state`);
      } else {
        log(
          `[buildx] builder "${name}" caps drifted (memory=${caps.memoryMb}m memory-swap=${caps.memorySwapMb}m ` +
            `cpu=${caps.cpuLimit} max-parallelism=${caps.maxParallelism}); recreating it, keeping its cache state`
        );
      }
    } else {
      log(`[buildx] builder "${name}" is not docker-container; recreating it for local cache export`);
    }
    await removeBuilder(executor, name);
  }
  return createAndVerify();
}

/**
 * Force-recreate the builder after a build died on a closed BuildKit worker.
 * Cache state is kept where buildx supports it; returns null for docker-driver fallback.
 */
export async function recoverContainerBuilder(
  executor: BuilderExecutor,
  log: (line: string) => void = () => {},
  env: NodeJS.ProcessEnv = process.env,
  host: { totalMemBytes?: number; cpus?: number } = {}
): Promise<string | null> {
  if (env.RUNNER_BUILDX_CONTAINER_BUILDER === "false") return null;
  const name = builderName(env);
  log(`[buildx] recovering builder "${name}" after closed BuildKit worker; recreating, keeping cache state`);
  await removeBuilder(executor, name);
  return ensureContainerBuilder(executor, log, env, host);
}

/** Build command prefix: container builder loads the image into Docker; fallback is plain docker build. */
export function dockerBuildPrefix(builder: string | null): string {
  return builder ? `docker buildx build --builder ${builder} --load` : "docker build";
}

/** Strip container-builder + local-cache flags for a one-shot docker-driver retry. */
export function fallbackBuildCommand(command: string, localCacheArgs: string): string {
  return command
    .replace(/^docker buildx build --builder \S+ --load/, "docker build")
    .replace(localCacheArgs, "");
}

export function isCacheExportUnsupported(output: string): boolean {
  return /Cache export is not supported for the docker driver/i.test(output);
}
