/**
 * Signed proxy headers for app traffic the control plane sends through the runner daemon
 * (`RUNNER_URL` + `x-target-port`): the edge rewrite (src/proxy.ts), the engine's start-up probe
 * (lifecycle.ts `resolveProbeTargets`), the health monitor and the cron runner.
 *
 *   x-syncbay-proxy-auth: v1.<unix-seconds>.<hex HMAC-SHA256(secret, "proxy.v1." + ts + "." + port)>
 *
 * The runner (runner/src/proxy-auth.ts, same canonical string) proxies a request only when the
 * token is valid for its exact target port (±5 min) and the port is a live app instance it
 * launched. The token is not single-use (it rides on every visitor request), so it must only
 * ever travel from the control plane to the runner over TLS; the runner strips it before the
 * request reaches the app. The secret is the shared runner secret (`readRunnerSecret()`, the
 * resolution `signRequest()` uses). Runners older than 1.7.0 ignore the header.
 */

import crypto from "node:crypto";
import { readRunnerSecret } from "@/lib/orchestrator/runner-secret";

export const PROXY_AUTH_HEADER = "x-syncbay-proxy-auth";
export const TARGET_PORT_HEADER = "x-target-port";

/** `v1.<ts>.<mac>` for `port`, signed at `nowMs`. */
export function proxyAuthToken(secret: string, port: number, nowMs: number = Date.now()): string {
  const ts = Math.floor(nowMs / 1000);
  const mac = crypto.createHmac("sha256", secret).update(`proxy.v1.${ts}.${port}`).digest("hex");
  return `v1.${ts}.${mac}`;
}

/**
 * Headers that route one request through the runner's reverse proxy to `port`. Without a runner
 * secret (production misconfiguration) the token is left out: an old runner still serves the
 * request, a 1.7.0+ runner answers 401 and the dashboard's runner check names the missing secret.
 */
export function runnerProxyHeaders(
  port: number,
  options: { secret?: string | null; now?: number } = {}
): Record<string, string> {
  const headers: Record<string, string> = { [TARGET_PORT_HEADER]: String(port) };
  const secret = options.secret ?? readRunnerSecret();
  if (secret) headers[PROXY_AUTH_HEADER] = proxyAuthToken(secret, port, options.now);
  return headers;
}

/** Removes visitor-supplied runner routing headers before the edge sets its own. */
export function stripRunnerProxyHeaders(headers: Headers): Headers {
  for (const name of [PROXY_AUTH_HEADER, TARGET_PORT_HEADER, "x-syncbay-port"]) headers.delete(name);
  return headers;
}
