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

import { resolveTierCaps, type TierEnforcementMode } from "./tiers.ts";

const MEMORY_RE = /^\d+(?:\.\d+)?[bkmg]$/i;
const CPUS_RE = /^\d+(?:\.\d+)?$/;
const PIDS_RE = /^\d+$/;
const USER_RE = /^[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)?$/;

function pick(env: NodeJS.ProcessEnv, key: string, fallback: string, re: RegExp): string {
  const value = env[key]?.trim();
  return value && re.test(value) ? value : fallback;
}

/** Parse a docker memory value ("512m", "1g") to MB; undefined if unset/invalid. */
export function memoryToMb(value: string | undefined): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)([bkmg])\s*$/i.exec(value || "");
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const mb = unit === "g" ? n * 1024 : unit === "m" ? n : unit === "k" ? n / 1024 : n / (1024 * 1024);
  return Math.max(1, Math.floor(mb));
}

export interface TierFlagOptions {
  instanceType?: string | null;
  /** Rollout flag from the control plane; default "off" = today's uniform caps. */
  tierEnforcement?: TierEnforcementMode;
  /** Existing services keep today's effective caps (1g / 1 CPU). */
  tierGrandfathered?: boolean;
  /** Host RAM in MB for admission clamping. */
  hostMemoryMb?: number;
  onLog?: (line: string) => void;
}

/**
 * Hardening flags for a customer app container, as a shell fragment.
 * With no tier options (or enforcement off / grandfathered) the output is
 * byte-identical to the historical uniform caps. In "log" mode the
 * would-be tier caps are logged but not applied. In "enforce" mode tier
 * caps apply, clamped by operator env ceilings and host RAM.
 */
export interface HardeningOptions {
  /**
   * Stock nginx images (a customer Dockerfile on `nginx:*`) start as root:
   * the entrypoint renders /etc/nginx/templates/*.template via envsubst and
   * the master then setgid/setuids its workers. Under --cap-drop=ALL both
   * fail and the container exits at startup ("setgid(101) failed"), which no
   * template fix can reach because the customer's own Dockerfile is used.
   * For those images only, add back the minimal caps the stock entrypoint
   * needs. Generated-template images run as USER nginx and do not get them.
   */
  nginxRootCaps?: boolean;
}

/** True when an image config runs stock nginx as root (entrypoint/cmd mentions nginx, no non-root USER). */
export function imageRunsRootNginx(config: { User?: string; Entrypoint?: string[] | null; Cmd?: string[] | null } | null | undefined): boolean {
  if (!config) return false;
  const user = (config.User || "").trim();
  if (user && user !== "root" && user !== "0" && !user.startsWith("0:")) return false;
  const argv = [...(config.Entrypoint || []), ...(config.Cmd || [])].join(" ");
  return /(^|[\s"'\/])nginx(\s|$|"|')/.test(argv);
}

export function containerHardeningFlags(env: NodeJS.ProcessEnv = process.env, tier?: TierFlagOptions, opts?: HardeningOptions): string {
  let memory = pick(env, "RUNNER_CONTAINER_MEMORY", "1g", MEMORY_RE);
  let cpus = pick(env, "RUNNER_CONTAINER_CPUS", "1", CPUS_RE);
  if (tier?.instanceType && tier.tierEnforcement && tier.tierEnforcement !== "off") {
    const capInput = {
      instanceType: tier.instanceType,
      mode: tier.tierEnforcement,
      grandfathered: tier.tierGrandfathered !== false,
      envMemoryCeilingMb: memoryToMb(env.RUNNER_CONTAINER_MEMORY),
      envCpuCeiling: Number(env.RUNNER_CONTAINER_CPUS) || undefined,
      hostMemoryMb: tier.hostMemoryMb,
    };
    const caps = resolveTierCaps(capInput);
    if (tier.tierEnforcement === "log") {
      // resolveTierCaps returns today's uniform caps unless enforcing, so
      // resolve the would-be tier caps separately for the log line. The
      // flags themselves stay byte-identical to the defaults in log mode.
      const wouldBe = resolveTierCaps({ ...capInput, mode: "enforce", grandfathered: false });
      tier.onLog?.(
        `[tiers] log-only: tier=${tier.instanceType} would apply ${wouldBe.memoryMb}m/${wouldBe.cpus}cpu` +
          `${wouldBe.clamped ? " (clamped by operator/host ceiling)" : ""}` +
          `${tier.tierGrandfathered !== false ? " grandfathered=1g/1" : ""}`
      );
    } else if (caps.applied) {
      memory = `${caps.memoryMb}m`;
      cpus = String(caps.cpus);
      if (caps.clamped) {
        tier.onLog?.(`[tiers] tier=${tier.instanceType} caps clamped to ${memory}/${cpus}cpu by operator/host ceiling`);
      }
    }
  }
  const pids = pick(env, "RUNNER_CONTAINER_PIDS", "512", PIDS_RE);
  const flags = [
    `--memory=${memory}`,
    `--memory-swap=${memory}`,
    `--cpus=${cpus}`,
    `--pids-limit=${pids}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    // Non-root images (e.g. the generated nginx static template) must still be
    // able to bind a service port below 1024 inside their own netns; the port
    // is only ever published on loopback to the runner proxy.
    "--sysctl=net.ipv4.ip_unprivileged_port_start=0",
  ];
  if (opts?.nginxRootCaps) {
    flags.push("--cap-add=SETGID", "--cap-add=SETUID", "--cap-add=CHOWN", "--cap-add=NET_BIND_SERVICE", "--cap-add=DAC_OVERRIDE", "--cap-add=FOWNER");
  }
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
