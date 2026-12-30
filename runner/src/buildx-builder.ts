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
 * it serves, or /health: 896 MiB RAM on a 1 GiB micro (1536 MiB at 2-2.5 GiB),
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
 * memory 896m on a 1 GiB host (1536m at 2-2.5 GiB), memory-swap twice the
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
  // The ceiling covers buildkitd + the build step + page cache for the npm cache
  // mount. 768m OOM-killed `npm ci` on large lockfiles (emochipk) even with the
  // install heap capped: the step and buildkitd together do not fit. 896m on a
  // 1 GiB micro still leaves headroom for daemon/health (it is a ceiling, not a
  // reservation, and max-parallelism=1 bounds the work), and swap absorbs peaks.
  const defaultMemoryMb = totalMemBytes <= 1.5 * 1024 ** 3 ? 896 : 1536;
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
    fs.writeFileSync(file, buildkitdConfig(caps));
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
  const inspect = await executor.execute(`docker buildx inspect ${name}`).catch(() => null);
  if (inspect?.exitCode === 0) {
    const output = `${inspect.stdout}\n${inspect.stderr}`;
    if (isContainerBuilder(output)) {
      if (!caps.enabled || capsRejected.has(capsKey)) return name;
      if (builderFingerprintFromInspect(output) === caps.fingerprint) return name;
      log(
        `[buildx] builder "${name}" caps drifted (memory=${caps.memoryMb}m memory-swap=${caps.memorySwapMb}m ` +
          `cpu=${caps.cpuLimit} max-parallelism=${caps.maxParallelism}); recreating it, keeping its cache state`
      );
    } else {
      log(`[buildx] builder "${name}" is not docker-container; recreating it for local cache export`);
    }
    // --keep-state preserves the builder's cache volume across the recreate;
    // older buildx without the flag falls back to a plain rm.
    const removed = await executor.execute(`docker buildx rm --keep-state ${name}`).catch(() => null);
    if (removed?.exitCode !== 0) await executor.execute(`docker buildx rm ${name}`).catch(() => null);
  }
  const configPath = caps.enabled ? writeBuildkitdConfig(name, caps, log) : null;
  let created = await executor.execute(builderCreateCommand(name, caps, configPath)).catch(() => null);
  if (created?.exitCode !== 0 && caps.enabled) {
    // A host whose Docker rejects a cap must still build: retry uncapped once
    // and remember, so drift detection does not recreate on every build.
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
  const verify = await executor.execute(`docker buildx inspect ${name}`).catch(() => null);
  if (verify?.exitCode !== 0 || !isContainerBuilder(`${verify.stdout}\n${verify.stderr}`)) {
    log(`[buildx] builder "${name}" did not verify as docker-container; falling back to docker driver`);
    return null;
  }
  log(
    caps.enabled && !capsRejected.has(capsKey)
      ? `[buildx] using docker-container builder "${name}" (--load, local cache, memory=${caps.memoryMb}m memory-swap=${caps.memorySwapMb}m cpu=${caps.cpuLimit} max-parallelism=${caps.maxParallelism})`
      : `[buildx] using docker-container builder "${name}" (--load, local cache export/import)`
  );
  return name;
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
