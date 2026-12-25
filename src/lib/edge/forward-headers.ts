/**
 * Request headers for traffic the edge forwards to a customer app.
 *
 * The Syncbay session cookie is scoped to `.syncbay.app` so the wake button works on service
 * hosts, which means browsers also send it to every `*.syncbay.app` app. The edge must remove it
 * (and every other NextAuth cookie) before forwarding, or a customer app would receive the
 * session tokens of the people who visit it — staff included.
 */

const PLATFORM_COOKIE = /^(?:__Secure-|__Host-)?(?:next-auth\.|authjs\.)|^sb_staff/i;

/** Removes platform auth cookies from a `Cookie` header; returns null when nothing is left. */
export function stripPlatformCookies(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  const kept = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !PLATFORM_COOKIE.test(part.split("=")[0].trim()));
  return kept.length > 0 ? kept.join("; ") : null;
}

/**
 * The only content codings allowed on the control-plane → runner → app hop.
 *
 * Browsers advertise `gzip, deflate, br, zstd`, but customer traffic reaches
 * the runner through a Vercel edge rewrite, and Vercel cannot decode a
 * zstd/br upstream body — it dropped the body and Chrome showed an empty
 * "This page couldn't load" while curl returned 200. Forwarding the
 * browser's header also let customer apps (Next.js) answer br themselves,
 * bypassing Caddy's encoder entirely. So the upstream negotiation is pinned
 * to gzip/identity here (and again in the runner daemon, defence in depth);
 * Vercel re-encodes for the browser on the last hop. An explicit
 * `gzip;q=0` refusal is honoured with identity only.
 */
export function normalizeAcceptEncoding(value: string | null | undefined): string {
  const refused = (coding: string) =>
    (value || "")
      .split(",")
      .some((part) => {
        const [name, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
        return name === coding && params.some((p) => /^q=0(?:\.0+)?$/.test(p));
      });
  if (refused("gzip")) return "identity";
  if (refused("identity")) return "gzip";
  return "gzip, identity";
}

/** Applies `stripPlatformCookies` to a Headers object in place. */
export function sanitizeForwardedHeaders(headers: Headers): Headers {
  const cookie = stripPlatformCookies(headers.get("cookie"));
  if (cookie) headers.set("cookie", cookie);
  else headers.delete("cookie");
  // Strip internal routing header set by the Cloudflare Worker — customer apps must not see it.
  headers.delete("x-syncbay-service-host");
  // Never offer br/zstd upstream: the Vercel rewrite hop cannot decode them
  // (see normalizeAcceptEncoding). This is the control-plane half of the fix;
  // Caddy encodes gzip only and the runner daemon re-normalizes.
  headers.set("accept-encoding", normalizeAcceptEncoding(headers.get("accept-encoding")));
  return headers;
}
