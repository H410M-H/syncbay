/**
 * Syncbay PaaS — NextAuth session-cookie scoping.
 *
 * Service hosts (`<svc>-<env>.syncbay.app`) are siblings of the dashboard host, so a
 * host-only session cookie never reaches them and the splash page's wake button gets 401.
 * In production the session cookie is scoped to `AUTH_COOKIE_DOMAIN`:
 * - set → that domain (e.g. `.syncbay.app`); `none` / `off` disables scoping;
 * - unset → `.syncbay.app` when NEXTAUTH_URL is on syncbay.app, otherwise host-only
 *   (a `.syncbay.app` cookie on a `*.vercel.app` preview would be rejected by the browser).
 * Outside production the NextAuth defaults are kept.
 *
 * The OAuth state and CSRF cookies are also scoped to the same domain so they survive
 * the GitHub/Google redirect round-trip on Amplify's serverless infrastructure.
 */

import type { CookiesOptions } from "next-auth";

const PLATFORM_DOMAIN = "syncbay.app";

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** The cookie domain to use, or null for host-only cookies. */
export function resolveAuthCookieDomain(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.NODE_ENV !== "production") return null;
  const explicit = env.AUTH_COOKIE_DOMAIN?.trim().toLowerCase();
  if (explicit) {
    if (explicit === "none" || explicit === "off") return null;
    return explicit.startsWith(".") ? explicit : `.${explicit}`;
  }
  const host = hostOf(env.NEXTAUTH_URL);
  if (host && (host === PLATFORM_DOMAIN || host.endsWith(`.${PLATFORM_DOMAIN}`))) return `.${PLATFORM_DOMAIN}`;
  return null;
}

/** `authOptions.cookies` override: scope session, state and CSRF cookies to the platform domain. */
export function buildAuthCookies(env: NodeJS.ProcessEnv = process.env): Partial<CookiesOptions> | undefined {
  const domain = resolveAuthCookieDomain(env);
  if (!domain) return undefined;
  const base = { httpOnly: true, sameSite: "lax" as const, path: "/", secure: true, domain };
  return {
    sessionToken: {
      name: "__Secure-next-auth.session-token",
      options: base,
    },
    callbackUrl: {
      name: "__Secure-next-auth.callback-url",
      options: { ...base, httpOnly: false },
    },
    csrfToken: {
      name: "__Host-next-auth.csrf-token",
      options: { httpOnly: false, sameSite: "lax", path: "/", secure: true },
    },
    pkceCodeVerifier: {
      name: "__Secure-next-auth.pkce.code_verifier",
      options: { ...base, maxAge: 60 * 15 },
    },
    state: {
      name: "__Secure-next-auth.state",
      options: { ...base, maxAge: 60 * 15 },
    },
    nonce: {
      name: "__Secure-next-auth.nonce",
      options: { ...base, maxAge: 60 * 15 },
    },
  };
}
