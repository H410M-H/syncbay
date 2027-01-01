/**
 * Syncbay Runner — direct host ingress (tenant traffic that bypasses the
 * Vercel control plane).
 *
 * Today every visitor request to `<service>.syncbay.app` / a custom domain is
 * rewritten by the Vercel edge (src/proxy.ts) to `runner.syncbay.app` with a
 * signed `x-target-port` (runner/src/proxy-auth.ts). That makes Vercel meter
 * every tenant byte twice (Fast Origin Transfer) and makes tenant sites die
 * with the control plane. Direct ingress instead points tenant DNS at this
 * host's Caddy, which terminates TLS (on-demand, ask-gated — see
 * deploy/aws/ec2/Caddyfile.ingress.example) and forwards to this daemon with
 * the visitor's Host intact; the daemon resolves Host → live app port from
 * its ingress table and proxies, no signature needed because tenant sites
 * are public and the daemon port itself is loopback-only (only Caddy can
 * reach it, and Caddy only forwards hosts it holds a certificate for).
 *
 * The table has two writers, newest authoritative snapshot wins:
 *  1. Local: `addTunnelIngress` after a deploy goes ACTIVE on this runner
 *     (plus restore from persisted jobs after a restart) — works with the
 *     control plane completely down.
 *  2. Pushed: the control plane POSTs a full signed snapshot to
 *     `/api/ingress/routes` (built from Postgres by
 *     `buildIngressRoutesFromDb`, the same table tunnel-sync publishes), so
 *     custom-domain add/delete, pause and replica changes land without a
 *     redeploy. Snapshots are persisted and reloaded on boot.
 *
 * Safety invariants (mirroring src/proxy.ts):
 *  - Exact hostname match only; unknown host → 404, never a fallback tenant.
 *  - Reserved/control-plane hosts (www, runner, api, …) are never routed to
 *    a tenant and never get a certificate via the ask endpoint.
 *  - A route only proxies while its port is a live app instance of this
 *    runner (`isLiveAppPort`), so a stale table cannot reach a database,
 *    the daemon, or a port recycled by another tenant's *database* — and a
 *    recycled app port is bounded by snapshot freshness (see design doc).
 *  - Visitor-supplied routing/forwarding headers are stripped and replaced
 *    with values derived at this hop (see `sanitizeDirectIngressHeaders`).
 */

import { isValidIngressHostname } from "./tunnel-config.ts";

/** Platform subdomains that are never customer services (mirror of src/lib/domains/alias.ts). */
export const RESERVED_PLATFORM_SUBDOMAINS = new Set([
  "www", "runner", "api", "app", "dashboard", "admin", "auth", "mail",
  "ftp", "ns1", "ns2", "status", "docs", "blog", "cname", "ingress",
]);

export type HostIngressMode = "on" | "off";

/** `RUNNER_HOST_INGRESS`: `on` enables Host-based tenant routing; anything else is off (fail closed). */
export function resolveHostIngressMode(value: string | undefined = process.env.RUNNER_HOST_INGRESS): HostIngressMode {
  return String(value || "").trim().toLowerCase() === "on" ? "on" : "off";
}

/** Lower-cased host without port/trailing dot; IPv6 literals keep brackets. Empty when unusable. */
export function normalizeIngressHost(raw: string | string[] | undefined): string {
  const value = (Array.isArray(raw) ? raw[0] || "" : raw || "").split(",")[0].trim().toLowerCase().replace(/\.$/, "");
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end === -1 ? "" : value.slice(0, end + 1);
  }
  return value.split(":")[0];
}

export function isIpHost(host: string): boolean {
  return host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/**
 * True when `host` may be a tenant site on direct ingress: a syntactically
 * valid public hostname that is not a control-plane/reserved platform name.
 * Multi-label `*.syncbay.app` is wildcard confusion, never a service
 * (generated hosts are one label), matching src/proxy.ts.
 */
export function isTenantIngressHost(host: string): boolean {
  if (!host || host === "localhost" || host.endsWith(".localhost") || isIpHost(host)) return false;
  if (host === "syncbay.app") return false;
  if (host.endsWith(".syncbay.app")) {
    const label = host.slice(0, -".syncbay.app".length);
    if (!label || label.includes(".") || RESERVED_PLATFORM_SUBDOMAINS.has(label)) return false;
  }
  return isValidIngressHostname(host);
}

/** True when Caddy may obtain/renew a certificate for `host`: exactly the routable tenant set. */
export function tlsAskAllowed(host: string, table: HostIngressTable): boolean {
  return isTenantIngressHost(host) && table.get(host)?.status === "ACTIVE";
}

export interface HostIngressRoute {
  hostname: string;
  /** Primary live app host port on this runner. */
  port: number;
  /** All replica ports (primary first) when the service is replicated. */
  ports?: number[];
  /** Only ACTIVE routes proxy; anything else answers 503 (paused/sleeping parity with the edge splash). */
  status: string;
  serviceId?: string;
  source: "local" | "snapshot";
}

export interface IngressSnapshot {
  version: number;
  generatedAt: number;
  routes: HostIngressRoute[];
}

const MAX_SNAPSHOT_ROUTES = 5000;

function validPort(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
}

/**
 * Validates an untrusted snapshot payload (already HMAC-verified by the
 * caller; this is shape/abuse validation). Returns null on any defect —
 * a bad snapshot must never partially replace a good table.
 */
export function parseIngressSnapshot(raw: unknown): IngressSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;
  const version = body.version;
  const generatedAt = body.generatedAt;
  if (!Number.isSafeInteger(version) || (version as number) < 0) return null;
  if (!Number.isSafeInteger(generatedAt) || (generatedAt as number) <= 0) return null;
  if (!Array.isArray(body.routes) || body.routes.length > MAX_SNAPSHOT_ROUTES) return null;
  const routes: HostIngressRoute[] = [];
  const seen = new Set<string>();
  for (const entry of body.routes) {
    if (!entry || typeof entry !== "object") return null;
    const r = entry as Record<string, unknown>;
    const hostname = normalizeIngressHost(typeof r.hostname === "string" ? r.hostname : undefined);
    if (!isTenantIngressHost(hostname) || seen.has(hostname)) return null;
    if (!validPort(r.port)) return null;
    let ports: number[] | undefined;
    if (r.ports !== undefined) {
      if (!Array.isArray(r.ports) || r.ports.length > 16 || !r.ports.every(validPort)) return null;
      ports = [...new Set([r.port as number, ...(r.ports as number[])])];
    }
    const status = typeof r.status === "string" && r.status ? r.status.toUpperCase() : "ACTIVE";
    seen.add(hostname);
    routes.push({
      hostname,
      port: r.port as number,
      ...(ports && ports.length > 1 ? { ports } : {}),
      status,
      ...(typeof r.serviceId === "string" && r.serviceId ? { serviceId: r.serviceId.slice(0, 128) } : {}),
      source: "snapshot",
    });
  }
  return { version: version as number, generatedAt: generatedAt as number, routes };
}

/** Hostname → route table. Snapshot replaces snapshot routes; local deploy routes merge over it. */
export class HostIngressTable {
  private routes = new Map<string, HostIngressRoute>();
  /** Highest snapshot version applied; older/equal snapshots are rejected (replay/stale writer). */
  public snapshotVersion = -1;
  public snapshotGeneratedAt = 0;

  get(hostname: string): HostIngressRoute | undefined {
    return this.routes.get(hostname);
  }

  get size(): number {
    return this.routes.size;
  }

  list(): HostIngressRoute[] {
    return [...this.routes.values()].sort((a, b) => a.hostname.localeCompare(b.hostname));
  }

  /** Local deploy/restore writer. Never overrides a fresher snapshot route for the same host+port set. */
  setLocal(route: Omit<HostIngressRoute, "source">): void {
    if (!isTenantIngressHost(route.hostname) || !validPort(route.port)) return;
    const existing = this.routes.get(route.hostname);
    if (existing?.source === "snapshot" && existing.port === route.port) return;
    this.routes.set(route.hostname, { ...route, source: "local" });
  }

  removeWhere(predicate: (route: HostIngressRoute) => boolean): boolean {
    let removed = false;
    for (const [host, route] of this.routes) {
      if (predicate(route)) {
        this.routes.delete(host);
        removed = true;
      }
    }
    return removed;
  }

  /**
   * Applies a full control-plane snapshot atomically. Returns false when the
   * snapshot is not newer than the one already applied. Local routes for
   * hosts the snapshot does not mention are kept only while they are newer
   * than the snapshot (a deploy that landed after the snapshot was built);
   * callers pass `localRouteAge` via route identity — simplest correct rule
   * used here: snapshot is authoritative for every host it lists, and local
   * routes it omits are dropped, because the snapshot is rebuilt from the
   * DB after every change that triggers a push (deploy ACTIVE included).
   */
  applySnapshot(snapshot: IngressSnapshot): boolean {
    if (snapshot.version <= this.snapshotVersion) return false;
    const next = new Map<string, HostIngressRoute>();
    for (const route of snapshot.routes) next.set(route.hostname, route);
    this.routes = next;
    this.snapshotVersion = snapshot.version;
    this.snapshotGeneratedAt = snapshot.generatedAt;
    return true;
  }

  /** Serializable form for the state volume (survives daemon restart / Vercel pause). */
  toJSON(): IngressSnapshot {
    return { version: Math.max(this.snapshotVersion, 0), generatedAt: this.snapshotGeneratedAt || Date.now(), routes: this.list() };
  }

  static fromJSON(raw: unknown): HostIngressTable | null {
    const snapshot = parseIngressSnapshot(raw);
    if (!snapshot) return null;
    const table = new HostIngressTable();
    // Persisted routes keep their source so a boot-time restore does not
    // masquerade as a fresh control-plane snapshot.
    const rawRoutes = (raw as { routes: Array<Record<string, unknown>> }).routes;
    snapshot.routes.forEach((route, i) => {
      if (rawRoutes[i]?.source === "local") route.source = "local";
    });
    table.applySnapshot(snapshot);
    return table;
  }
}

/**
 * Headers a direct-ingress visitor must not be able to inject into a tenant
 * app: routing selectors, platform identity, and forwarding claims. Caddy
 * appends its own X-Forwarded-*; the daemon (loopback-only, behind Caddy)
 * trusts only the last X-Forwarded-For hop Caddy appended.
 */
export const DIRECT_INGRESS_STRIP_HEADERS = [
  "x-target-port",
  "x-syncbay-proxy-auth",
  "x-syncbay-port",
  "x-syncbay-upstream",
  "x-syncbay-service-host",
  "x-syncbay-signature",
  "x-syncbay-timestamp",
  "x-syncbay-nonce",
  "x-runner-secret",
  "x-pathname",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "x-vercel-forwarded-for",
  "x-vercel-ip-country",
  "x-vercel-ip-city",
  "x-real-ip",
] as const;

/** Client IP from the X-Forwarded-For chain Caddy appended (last hop), else the socket peer. */
export function directIngressClientIp(forwardedFor: string | string[] | undefined, socketAddress: string | undefined): string {
  const chain = (Array.isArray(forwardedFor) ? forwardedFor.join(",") : forwardedFor || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return chain.at(-1) || socketAddress || "";
}

/**
 * Path forwarded to a tenant upstream on direct ingress. Mirrors
 * `tenantUpstreamPathname` in src/proxy.ts: Cloudflare image-resizing URLs
 * collapse to the inner source path on the same tenant; absolute sources
 * collapse to their pathname (never fetch the foreign host).
 */
export function tenantUpstreamPathname(pathname: string): string {
  const prefix = "/cdn-cgi/image/";
  if (!pathname.startsWith(prefix)) return pathname;
  const rest = pathname.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash === -1) return pathname;
  const src = rest.slice(slash + 1);
  if (!src) return pathname;
  if (/^https?:\/\//i.test(src)) {
    try {
      return new URL(src).pathname;
    } catch {
      return pathname;
    }
  }
  return src.startsWith("/") ? src : `/${src}`;
}

/** Platform-only paths that cannot be served by a tenant app or this daemon. */
export function isPlatformOnlyPath(pathname: string): boolean {
  return (
    /^\/api\/deployments\/[^/]+\/logs\/stream$/.test(pathname) ||
    pathname === "/api/v1/services/wake" ||
    pathname.startsWith("/api/v1/services/wake/") ||
    pathname === "/service-preview" ||
    pathname.startsWith("/service-preview/")
  );
}

/**
 * Fixed-window per-(host, IP) limiter: the direct-ingress floor that replaces
 * the Vercel-edge WAF rate limit until per-service WAF rules are pushed to
 * the runner. Bounded memory (oldest buckets evicted).
 */
export class IngressRateLimiter {
  private buckets = new Map<string, { windowStart: number; count: number }>();

  constructor(
    private readonly limitPerMinute: number,
    private readonly maxBuckets = 50_000
  ) {}

  /** True when the request is within budget. `limitPerMinute <= 0` disables limiting. */
  allow(key: string, nowMs: number = Date.now()): boolean {
    if (this.limitPerMinute <= 0) return true;
    const windowStart = Math.floor(nowMs / 60_000) * 60_000;
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.windowStart !== windowStart) {
      this.buckets.set(key, { windowStart, count: 1 });
      while (this.buckets.size > this.maxBuckets) {
        const oldest = this.buckets.keys().next().value;
        if (oldest === undefined) break;
        this.buckets.delete(oldest);
      }
      return true;
    }
    bucket.count++;
    return bucket.count <= this.limitPerMinute;
  }
}

export function resolveIngressRatePerMinute(value: string | undefined = process.env.RUNNER_INGRESS_RATE_PER_MIN): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 1200;
}
