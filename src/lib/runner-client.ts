/**
 * Syncbay PaaS — Signed runner HTTP client for managed databases & terminals.
 * Uses the driver's canonical `${ts}.${nonce}.${METHOD}.${path}.${payload}` signature: `path` is the
 * pathname without query, POST payload is the raw body, GET/DELETE payload is the request pathname
 * plus its query string, if any (matches runner/src/services.ts).
 * Every call gets a fresh `X-Syncbay-Nonce`, which the runner accepts only once.
 */

import { boundResponseBody, resolveRunnerSecret, signRequest } from "@/lib/orchestrator/runner-driver";

export function getRunnerBaseUrl(): string | null {
  const raw = process.env.RUNNER_URL?.trim();
  if (!raw) return null;
  const withScheme = /^https?:\/\//i.test(raw)
    ? raw
    : /^(localhost|127\.|0\.0\.0\.0)/.test(raw)
    ? `http://${raw}`
    : `https://${raw}`;
  return withScheme.replace(/\/+$/, "");
}

export async function runnerFetch(
  pathname: string,
  init: { method?: "GET" | "POST" | "DELETE"; body?: unknown; signal?: AbortSignal; timeoutMs?: number; secret?: string } = {}
): Promise<Response> {
  const base = getRunnerBaseUrl();
  if (!base) throw new Error("RUNNER_URL is not configured");

  const method = init.method || (init.body !== undefined ? "POST" : "GET");
  const bodyStr = method === "POST" ? JSON.stringify(init.body ?? {}) : undefined;
  // The canonical `path` is the bare pathname (what the runner reads from `url.pathname`); a
  // GET/DELETE payload is the full request target, so any query string is covered by the HMAC.
  // Normalised through the WHATWG parser (as fetch and the runner both do), so the signed bytes
  // are exactly what arrives.
  const target = new URL(pathname, "http://runner.invalid");
  const barePath = target.pathname;
  const requestTarget = `${target.pathname}${target.search}`;
  const { headers: signedHeaders } = signRequest(init.secret ?? resolveRunnerSecret(), method, barePath, bodyStr ?? requestTarget);

  const controller = new AbortController();
  const deadlineAt = init.timeoutMs ? Date.now() + init.timeoutMs : 0;
  const timer = init.timeoutMs ? setTimeout(() => controller.abort(), init.timeoutMs) : null;
  init.signal?.addEventListener("abort", () => controller.abort(), { once: true });

  try {
    const response = await fetch(`${base}${requestTarget}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...signedHeaders,
      },
      body: bodyStr,
      signal: controller.signal,
      cache: "no-store",
    });
    // Streaming callers pass no timeout and keep the raw stream; timed
    // callers get the same deadline on the body as on the headers, so a
    // stalled body cannot hang a restore/query past its timeout.
    if (init.timeoutMs) boundResponseBody(response, controller, deadlineAt);
    return response;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runnerJson<T = any>(
  pathname: string,
  init: Parameters<typeof runnerFetch>[1] = {}
): Promise<T> {
  const res = await runnerFetch(pathname, { timeoutMs: 30000, ...init });
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (!res.ok) {
    throw new Error(`Runner ${init.method || "GET"} ${pathname} failed (HTTP ${res.status}): ${data.error || "unknown error"}`);
  }
  return data as T;
}
