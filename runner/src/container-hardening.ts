/**
 * Tenant container hardening (F-01).
 *
 * Every customer app container runs with resource caps, no Linux
 * capabilities, no privilege escalation, and its published port bound to
 * loopback only (the runner proxy is the only intended ingress; binding
 * 0.0.0.0 would bypass proxy-auth/WAF on a network-reachable host).
 *
 * Caps are operator-tunable via env, validated so a typo cannot inject
 * extra docker flags:
 *   RUNNER_CONTAINER_MEMORY   (default "1g", e.g. "512m", "2g")
 *   RUNNER_CONTAINER_CPUS     (default "1", e.g. "0.5", "2")
 *   RUNNER_CONTAINER_PIDS     (default "512")
 *   RUNNER_CONTAINER_USER     (optional, e.g. "1000:1000" — non-root)
 *   RUNNER_CONTAINER_READONLY ("true" for a read-only rootfs + tmpfs /tmp)
 *
 * Non-root/read-only are opt-in, not defaults: arbitrary customer images
 * commonly write to their workdir or chown on entrypoint, and forcing
 * either would break deploys that work today. Operators whose images are
 * known-good can turn them on per runner.
 */

const MEMORY_RE = /^\d+(?:\.\d+)?[bkmg]$/i;
const CPUS_RE = /^\d+(?:\.\d+)?$/;
const PIDS_RE = /^\d+$/;
const USER_RE = /^[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)?$/;

function pick(env: NodeJS.ProcessEnv, key: string, fallback: string, re: RegExp): string {
  const value = env[key]?.trim();
  return value && re.test(value) ? value : fallback;
}

/** Hardening flags for a customer app container, as a shell fragment. */
export function containerHardeningFlags(env: NodeJS.ProcessEnv = process.env): string {
  const memory = pick(env, "RUNNER_CONTAINER_MEMORY", "1g", MEMORY_RE);
  const cpus = pick(env, "RUNNER_CONTAINER_CPUS", "1", CPUS_RE);
  const pids = pick(env, "RUNNER_CONTAINER_PIDS", "512", PIDS_RE);
  const flags = [
    `--memory=${memory}`,
    `--memory-swap=${memory}`,
    `--cpus=${cpus}`,
    `--pids-limit=${pids}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
  ];
  const user = env.RUNNER_CONTAINER_USER?.trim();
  if (user && USER_RE.test(user)) flags.push(`--user=${user}`);
  if ((env.RUNNER_CONTAINER_READONLY || "").toLowerCase() === "true") {
    flags.push("--read-only", "--tmpfs=/tmp:rw,noexec,nosuid,size=256m");
  }
  return flags.join(" ");
}

/**
 * Resource caps for managed database containers. No cap-drop /
 * no-new-privileges here: the official Postgres/MySQL entrypoints start as
 * root and step down with gosu, which both flags would break.
 */
export function databaseContainerCapArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  const memory = pick(env, "RUNNER_DB_CONTAINER_MEMORY", "1g", MEMORY_RE);
  const cpus = pick(env, "RUNNER_DB_CONTAINER_CPUS", "1", CPUS_RE);
  const pids = pick(env, "RUNNER_DB_CONTAINER_PIDS", "512", PIDS_RE);
  return [`--memory=${memory}`, `--memory-swap=${memory}`, `--cpus=${cpus}`, `--pids-limit=${pids}`];
}

/**
 * Native (host-process) execution runs customer code unsandboxed on the
 * runner host. It exists for single-user hosts without Docker (Termux);
 * in production it is off unless the operator explicitly opts in with
 * RUNNER_ALLOW_NATIVE=true, knowing the host is single-tenant.
 */
export function nativeExecutionAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if ((env.RUNNER_ALLOW_NATIVE || "").toLowerCase() === "true") return true;
  if ((env.RUNNER_ALLOW_NATIVE || "").toLowerCase() === "false") return false;
  return env.NODE_ENV !== "production";
}
