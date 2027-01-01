/**
 * Hostname classification for the Add Domain flow (pure, client-safe).
 *
 * A single-label `*.syncbay.app` name is a platform alias for a service, not a
 * custom domain: it needs no DNS verification, Cloudflare hostname, or plan
 * custom-domain allowance. Reserved platform names and multi-label names are
 * rejected with a specific reason the UI can show inline before submit.
 */
import { PLATFORM_DOMAIN } from "./service-hosts";

export const RESERVED_PLATFORM_SUBDOMAINS = new Set([
  "www", "runner", "api", "app", "dashboard", "admin", "auth", "mail",
  "ftp", "ns1", "ns2", "status", "docs", "blog", "cname", "ingress",
]);

export type HostnameKind =
  | { kind: "platform-alias"; hostname: string }
  | { kind: "custom"; hostname: string }
  | { kind: "invalid"; hostname: string; reason: string };

export function normalizeHostnameInput(input: string): string {
  return input.toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
}

export function classifyHostname(input: string): HostnameKind {
  const hostname = normalizeHostnameInput(input);
  if (!hostname) return { kind: "invalid", hostname, reason: "Enter a domain, e.g. dev-portfolio.syncbay.app or app.example.com." };
  if (hostname === PLATFORM_DOMAIN)
    return { kind: "invalid", hostname, reason: "syncbay.app itself can't be assigned. Pick a subdomain like dev-portfolio.syncbay.app." };
  if (hostname === "localhost" || hostname.endsWith(".localhost"))
    return { kind: "invalid", hostname, reason: "localhost names only work on your own machine. Use a syncbay.app subdomain or your own domain." };
  if (hostname.endsWith(`.${PLATFORM_DOMAIN}`)) {
    const label = hostname.slice(0, -`.${PLATFORM_DOMAIN}`.length);
    if (label.includes("."))
      return { kind: "invalid", hostname, reason: "Syncbay subdomains are one label only, e.g. dev-portfolio.syncbay.app." };
    if (RESERVED_PLATFORM_SUBDOMAINS.has(label))
      return { kind: "invalid", hostname, reason: `"${label}" is reserved by Syncbay. Choose another subdomain.` };
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) || label.length > 63)
      return { kind: "invalid", hostname, reason: "Subdomain can use lowercase letters, numbers and hyphens, and can't start or end with a hyphen." };
    return { kind: "platform-alias", hostname };
  }
  return { kind: "custom", hostname };
}
