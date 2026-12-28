/**
 * The shared runner HMAC secret, read from the environment: RUNNER_WEBHOOK_SECRET →
 * RUNNER_SECRET → SYNCBAY_WEBHOOK_SECRET. Outside production a well-known dev default keeps local
 * setups working; in production a missing secret is `null` (callers decide how to fail).
 *
 * Rotation (dual-accept): during a staged rotation the incoming secret is deployed as
 * RUNNER_SECRET_NEXT and, after the env swap, the outgoing secret is kept briefly as
 * RUNNER_SECRET_PREVIOUS. Verification accepts current, next and previous so neither side
 * 401s during the switchover; signing always uses the current secret. Remove NEXT/PREVIOUS
 * once activation is verified — a lingering slot keeps an old secret valid.
 *
 * Dependency-free so the edge proxy (src/proxy.ts) can use it without loading the runner drivers.
 * `resolveRunnerSecret()` in runner-driver.ts is the throwing wrapper used by signed API calls.
 */

/** Dev-only fallback secret. Never used when NODE_ENV=production. */
const DEV_RUNNER_SECRET = "syncbay-runner-secret";

type RunnerSecretSlot = "current" | "next" | "previous";

interface RunnerSecretEntry {
  slot: RunnerSecretSlot;
  secret: string;
}

export function readRunnerSecret(): string | null {
  const secret = process.env.RUNNER_WEBHOOK_SECRET || process.env.RUNNER_SECRET || process.env.SYNCBAY_WEBHOOK_SECRET;
  if (secret) return secret;
  return process.env.NODE_ENV === "production" ? null : DEV_RUNNER_SECRET;
}

/**
 * Every configured secret accepted for verification, current first, duplicates removed.
 * The dev fallback is excluded by default so "no secret configured" stays detectable
 * (edge-register is open in dev only when nothing is configured); signed-request
 * verification opts in because local signing uses that same fallback.
 */
export function readRunnerSecrets(includeDevFallback = false): RunnerSecretEntry[] {
  const entries: RunnerSecretEntry[] = [];
  const seen = new Set<string>();
  const push = (slot: RunnerSecretSlot, secret: string | null | undefined) => {
    if (secret && !seen.has(secret)) {
      seen.add(secret);
      entries.push({ slot, secret });
    }
  };
  push("current", includeDevFallback ? readRunnerSecret() : process.env.RUNNER_WEBHOOK_SECRET || process.env.RUNNER_SECRET || process.env.SYNCBAY_WEBHOOK_SECRET);
  push("next", process.env.RUNNER_SECRET_NEXT);
  push("previous", process.env.RUNNER_SECRET_PREVIOUS);
  return entries;
}
