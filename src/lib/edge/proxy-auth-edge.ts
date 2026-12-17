/**
 * Edge-compatible proxy-auth using the Web Crypto API (no node:crypto).
 * Used by src/proxy.ts (middleware) which must compile for the Edge runtime.
 * Server-side callers keep using proxy-auth.ts (synchronous, node:crypto).
 */

import { readRunnerSecret } from "@/lib/orchestrator/runner-secret";

export const PROXY_AUTH_HEADER = "x-syncbay-proxy-auth";
export const TARGET_PORT_HEADER = "x-target-port";

/** Removes visitor-supplied runner routing headers before the edge sets its own. */
export function stripRunnerProxyHeaders(headers: Headers): Headers {
  for (const name of [PROXY_AUTH_HEADER, TARGET_PORT_HEADER, "x-syncbay-port"]) headers.delete(name);
  return headers;
}

async function proxyAuthTokenEdge(secret: string, port: number, nowMs: number = Date.now()): Promise<string> {
  const ts = Math.floor(nowMs / 1000);
  const message = `proxy.v1.${ts}.${port}`;
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  const mac = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `v1.${ts}.${mac}`;
}

export async function runnerProxyHeaders(
  port: number,
  options: { secret?: string | null; now?: number } = {}
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { [TARGET_PORT_HEADER]: String(port) };
  const secret = options.secret ?? readRunnerSecret();
  if (secret) headers[PROXY_AUTH_HEADER] = await proxyAuthTokenEdge(secret, port, options.now);
  return headers;
}
