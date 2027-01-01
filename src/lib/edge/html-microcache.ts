/**
 * Anonymous public-HTML micro-cache eligibility (Vercel Fast Origin Transfer).
 *
 * Tenant HTML was `private, no-cache`, so every view ran the Vercel function
 * and proxied to the runner. A short shared-cache TTL (120 s + SWR) lets the
 * Vercel CDN and Cloudflare (respect-origin rule) serve repeat anonymous
 * views without a function invocation.
 *
 * Safety is in the exclusions, not the TTL: any cookie, authorization, RSC /
 * prefetch payload, sensitive path, or credential-bearing query makes the
 * request ineligible, and the response is only cached when the upstream
 * verified 200 text/html with no Set-Cookie and no explicit no-store.
 * Personalised/cart/auth HTML therefore never enters the shared cache.
 */

export const HTML_MICROCACHE_CONTROL =
  "public, max-age=0, s-maxage=120, stale-while-revalidate=600";
export const HTML_MICROCACHE_CDN_CONTROL =
  "public, s-maxage=120, stale-while-revalidate=600";

const SENSITIVE_SEGMENTS = new Set([
  "api",
  "backend",
  "cart",
  "checkout",
  "admin",
  "auth",
  "login",
  "logout",
  "register",
  "signup",
  "account",
  "dashboard",
  "settings",
  "profile",
  "orders",
  "order",
  "payment",
  "payments",
  "billing",
  "_next",
  ".well-known",
  "health",
  "healthz",
]);

const SENSITIVE_QUERY_KEYS = new Set([
  "_rsc",
  "token",
  "code",
  "password",
  "secret",
  "session",
  "auth",
  "redirect",
  "redirect_uri",
  "next",
  "callback",
  "callbackurl",
]);

export function isHtmlMicroCacheRequest(input: {
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  headers: Headers;
}): boolean {
  const { method, pathname, searchParams, headers } = input;
  if (method !== "GET" && method !== "HEAD") return false;
  // Any identity signal at all disqualifies: shared cache must only ever
  // hold the anonymous variant of a page.
  if (headers.get("cookie")) return false;
  if (headers.get("authorization")) return false;
  if (headers.get("range")) return false;
  // RSC / prefetch payloads share the document URL but not its body.
  if (headers.get("rsc") === "1") return false;
  if (headers.get("next-router-prefetch") === "1") return false;
  if (headers.get("next-router-state-tree")) return false;
  const accept = headers.get("accept") || "";
  if (accept && !accept.includes("text/html") && !accept.includes("*/*")) return false;
  const dest = headers.get("sec-fetch-dest") || "";
  if (dest && dest !== "document" && dest !== "iframe" && dest !== "empty") return false;

  const segments = pathname.split("/").filter(Boolean);
  if (segments.some((s) => SENSITIVE_SEGMENTS.has(s.toLowerCase()))) return false;
  const last = segments[segments.length - 1] || "";
  // Documents only: extensionless routes or explicit .html/.htm.
  if (last.includes(".") && !/\.html?$/i.test(last)) return false;

  for (const key of searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) return false;
  }
  return true;
}

export function isHtmlMicroCacheResponse(status: number, headers: Headers): boolean {
  if (status !== 200) return false;
  if (!(headers.get("content-type") || "").toLowerCase().includes("text/html")) return false;
  // A Set-Cookie means the upstream started a session/cart for this visitor;
  // caching that body (and stripping the cookie) would break it.
  if (headers.has("set-cookie")) return false;
  const vary = (headers.get("vary") || "").toLowerCase();
  if (vary.includes("cookie") || vary.includes("authorization") || vary === "*") return false;
  // Respect an explicit no-store. Generic `private, no-cache` from a
  // framework default is what this micro-cache exists to override, but only
  // for the verified-anonymous, cookie-free response above.
  const cc = (headers.get("cache-control") || "").toLowerCase();
  if (cc.includes("no-store")) return false;
  return true;
}
