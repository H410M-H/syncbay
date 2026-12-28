/**
 * Syncbay Runner Agent — authentication of proxied application traffic.
 *
 * The daemon reverse-proxies a request to `127.0.0.1:<port>` when it carries `x-target-port`
 * (or `?__sb_port=`). The runner URL is public, so the control plane proves each such request
 * with a per-port token (`signProxyAuth()` here, mirrored by `src/lib/edge/proxy-auth.ts`):
 *
 *   x-syncbay-proxy-auth: v1.<unix-seconds>.<hex HMAC-SHA256(secret, "proxy.v1." + ts + "." + port)>
 *
 * - Valid for ±5 minutes around `ts`, compared timing-safe.
 * - Not single-use: the edge sends it on every visitor request for that port, so a nonce cache
 *   would cost a write per request. The header is only ever sent from the control plane to the
 *   runner over TLS (`RUNNER_URL` is https in production) and is stripped before the request
 *   reaches the app, so a customer app never sees a token it could replay.
 * - A token binds one port only: it does not let anyone reach another port.
 *
 * `RUNNER_PROXY_AUTH=off` (emergency escape hatch for an old control plane) disables the token
 * check; the target must still be a live app instance of this runner.
 */

import * as crypto from "node:crypto";
import type { RunnerSecretEntry } from "./runner-secrets.ts";

export const PROXY_AUTH_HEADER = "x-syncbay-proxy-auth";
export const PROXY_AUTH_TOLERANCE_SECONDS = 300;

const TOKEN_PATTERN = /^v1\.(\d{1,12})\.([a-f0-9]{64})$/i;

function proxyAuthMac(secret: string, ts: number, port: number): string {
  return crypto.createHmac("sha256", secret).update(`proxy.v1.${ts}.${port}`).digest("hex");
}

/**
 * Token for `port` (used by tests and in-process callers; the control plane has its own copy).
 * Signing always uses the single current secret; next/previous are verify-only
 * (see `verifyProxyAuthAny` and runner-secrets.ts).
 */
export function signProxyAuth(secret: string, port: number, nowMs: number = Date.now()): string {
  const ts = Math.floor(nowMs / 1000);
  return `v1.${ts}.${proxyAuthMac(secret, ts, port)}`;
}

/** True when `header` is a valid, unexpired token for exactly `port`. */
export function verifyProxyAuth(secret: string, port: number, header: unknown, nowMs: number = Date.now()): boolean {
  if (!secret || typeof header !== "string" || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  const match = TOKEN_PATTERN.exec(header.trim());
  if (!match) return false;
  const ts = Number(match[1]);
  if (!Number.isSafeInteger(ts) || Math.abs(nowMs / 1000 - ts) > PROXY_AUTH_TOLERANCE_SECONDS) return false;
  const provided = Buffer.from(match[2], "hex");
  const expected = Buffer.from(proxyAuthMac(secret, ts, port), "hex");
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

/**
 * Dual-accept verification for secret rotation: the entry whose secret
 * (current, next or previous) verifies the token for `port`, or null. Every
 * slot is checked, so timing does not reveal which slot matched.
 */
export function verifyProxyAuthAny(
  entries: readonly RunnerSecretEntry[],
  port: number,
  header: unknown,
  nowMs: number = Date.now()
): RunnerSecretEntry | null {
  let matched: RunnerSecretEntry | null = null;
  for (const entry of entries) {
    if (verifyProxyAuth(entry.secret, port, header, nowMs) && !matched) matched = entry;
  }
  return matched;
}

export type ProxyAuthMode = "required" | "off";

/** `RUNNER_PROXY_AUTH`: `required` (default) or `off`. Anything else is treated as `required`. */
export function resolveProxyAuthMode(value: string | undefined = process.env.RUNNER_PROXY_AUTH): ProxyAuthMode {
  return String(value || "").trim().toLowerCase() === "off" ? "off" : "required";
}

/** Parses a target port from `x-target-port` / `__sb_port`; null when absent or not a port number. */
export function parseTargetPort(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !/^\d{1,5}$/.test(raw.trim())) return null;
  const port = Number(raw.trim());
  return port >= 1 && port <= 65535 ? port : null;
}
