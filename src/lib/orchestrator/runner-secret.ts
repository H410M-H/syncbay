/**
 * The shared runner HMAC secret, read from the environment: RUNNER_WEBHOOK_SECRET →
 * RUNNER_SECRET → SYNCBAY_WEBHOOK_SECRET. Outside production a well-known dev default keeps local
 * setups working; in production a missing secret is `null` (callers decide how to fail).
 *
 * Dependency-free so the edge proxy (src/proxy.ts) can use it without loading the runner drivers.
 * `resolveRunnerSecret()` in runner-driver.ts is the throwing wrapper used by signed API calls.
 */

/** Dev-only fallback secret. Never used when NODE_ENV=production. */
const DEV_RUNNER_SECRET = "syncbay-runner-secret";

export function readRunnerSecret(): string | null {
  const secret = process.env.RUNNER_WEBHOOK_SECRET || process.env.RUNNER_SECRET || process.env.SYNCBAY_WEBHOOK_SECRET;
  if (secret) return secret;
  return process.env.NODE_ENV === "production" ? null : DEV_RUNNER_SECRET;
}
