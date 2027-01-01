/**
 * Syncbay PaaS — Database-backed edge route resolution.
 *
 * Shared by `/api/v1/services/edge-resolve` and the `DbResolveStore` L2 tier of
 * the edge service registry, so the proxy can hydrate routes straight from
 * Postgres without self-fetching an API route.
 *
 * Routing is EXACT only. A platform host resolves through its own registered
 * `Domain` row (or, for internal callers, an exact service id). The previous
 * fuzzy fallbacks — hostname `startsWith`, first-hyphen-token service slug,
 * service-name prefix, newest-first — could cross-route similarly named
 * services (e.g. every tenant named `web`, or `web-production` vs
 * `web-production-2`) to whichever service was created most recently, so a
 * tenant root could serve another tenant's app. Never reintroduce them:
 * `claimDefaultHostname()` gives every service its own Domain row.
 */

import { db } from "@/lib/db";
import type { ServiceRouteEntry } from "@/lib/edge/service-registry";
import { parseReplicaPorts, replicaUpstreams } from "@/lib/replicas";
import { claimDefaultHostname, claimExactPlatformHostname } from "@/lib/domains/claim";
import { generateDefaultSubdomain } from "@/lib/domains/service-hosts";

interface ResolveOptions {
  /**
   * Only match a `Domain` row whose hostname equals the input exactly and is
   * verified (`ACTIVE`). Used for custom domains so arbitrary hosts never
   * match a service by name.
   */
  exactHostname?: boolean;
}

/**
 * Exact `Domain.hostname` candidates for an input that may be a bare platform
 * subdomain (`web-production`), a full platform hostname
 * (`web-production.syncbay.app`) or a custom domain. No prefixes, ever.
 */
export function exactHostnameCandidates(subdomainOrHost: string): string[] {
  const input = (subdomainOrHost || "").trim().toLowerCase().replace(/\.$/, "");
  if (!input) return [];
  const candidates = new Set<string>([input]);
  if (!input.includes(".")) {
    candidates.add(`${input}.syncbay.app`);
  }
  return [...candidates];
}

/**
 * Resolves a subdomain (`web-production`), platform hostname or custom domain
 * to a route entry using the latest deployment of the matching service.
 * Returns `null` when no service matches exactly.
 */
export async function resolveServiceRouteFromDb(
  subdomainOrHost: string,
  options: ResolveOptions = {}
): Promise<ServiceRouteEntry | null> {
  const subdomain = (subdomainOrHost || "").trim().toLowerCase();
  if (!subdomain) return null;

  // A handful of recent deployments: enough to find the live one behind a newer build or failure.
  const serviceInclude = {
    deployments: { orderBy: { createdAt: "desc" as const }, take: 8 },
  };

  // 1. Exact registered Domain record only (excluding deleted services).
  const domain = await db.domain.findFirst({
    where: options.exactHostname
      ? { hostname: subdomain, status: "ACTIVE", service: { deletedAt: null } }
      : {
          hostname: { in: exactHostnameCandidates(subdomain) },
          service: { deletedAt: null },
        },
    include: { service: { include: serviceInclude } },
  });

  let service = domain?.service ?? null;

  // 2. Internal callers (domain-upstream) resolve by exact service id.
  //    No service-name or slug heuristics: names are not unique across
  //    workspaces, so name matching cross-routes tenants.
  if (!service && !options.exactHostname) {
    service = await db.service.findFirst({
      where: { id: subdomain, deletedAt: null },
      include: serviceInclude,
    });
  }

  // 3. Registry self-heal: a legacy service whose generated Domain row was
  //    never claimed (created before claimDefaultHostname, or the claim
  //    failed silently at deploy time) answered "Service not found" forever
  //    even while its container was ACTIVE — the route existed only in the
  //    in-memory/Redis registry and vanished on restart. If exactly one
  //    non-deleted service's generated hostname equals this platform host
  //    exactly, claim the row now (persisting the registry in Postgres) and
  //    resolve through it. Exact equality only: never prefix, never
  //    newest-first. Duplicate owners narrow to the single live one; a
  //    suffixed primary row reclaims the canonical host as an alias.
  if (!service && !options.exactHostname && typeof (db as any).service?.findMany === "function") {
    const host = subdomain.includes(".") ? subdomain : `${subdomain}.syncbay.app`;
    if (host.endsWith(".syncbay.app")) {
      const candidates = await (db as any).service
        .findMany({
          where: { deletedAt: null },
          include: { environment: true, ...serviceInclude },
          take: 500,
        })
        .catch(() => []);
      const owners = (candidates || []).filter(
        (s: any) => generateDefaultSubdomain(s.name || "web", s.environment?.name || "production") === host
      );
      // Duplicate name+env services (retried creates) must not make the live
      // one unresolvable: narrow to the owner that is actually deployed.
      // Still ambiguous (two live owners) stays a 404.
      const liveOwners = owners.filter((s: any) =>
        (s.deployments || []).some((d: any) => d.status === "ACTIVE" && d.assignedPort)
      );
      const owner = owners.length === 1 ? owners[0] : liveOwners.length === 1 ? liveOwners[0] : null;
      if (owner) {
        const claimed = await claimDefaultHostname(db, {
          id: owner.id,
          name: owner.name,
          environment: { name: owner.environment?.name },
        }).catch(() => null);
        if (claimed === host) {
          service = owner;
        } else if (claimed && (await claimExactPlatformHostname(db, owner.id, host).catch(() => false))) {
          // Primary generated row is a suffixed variant, so claimDefault
          // returned that instead of the canonical host being requested.
          // The canonical host is unheld (step 1 found no live row), so
          // reclaim it as an alias for this exact owner.
          service = owner;
        }
      }
    }
  }

  if (!service) return null;

  // The live version keeps serving while a newer deployment builds, and after one fails.
  const newest = service.deployments?.[0];
  let live = service.deployments?.find((d) => d.status === "ACTIVE" && d.assignedPort);
  if (!live && typeof (db as any).deployment?.findFirst === "function") {
    // The window above is only the newest few deployments: after enough failed
    // retries (emochipk: 9) the still-running ACTIVE version falls out of it
    // and the host answered 502 "Service is in FAILED state" while its
    // container was up. Ask for the live version directly.
    live = await (db as any).deployment
      .findFirst({
        where: { serviceId: service.id, status: "ACTIVE", assignedPort: { not: null } },
        orderBy: { createdAt: "desc" },
      })
      .catch(() => null);
  }
  const latest = live || newest;
  const status = service.isPaused ? "SLEEPING" : latest?.status || "NOT_FOUND";
  // `assignedPort` is the host port on the runner; `service.port` (the app's own port) is only a
  // last resort for deployments recorded before host ports were stored.
  const targetPort = latest?.assignedPort || service.port || 3000;
  const isLocal = Boolean(
    latest?.runnerDriver === "local" ||
      (!latest?.runnerDriver &&
        (latest?.cfContainerId?.startsWith("c_local_") ||
          (latest?.cfContainerId?.startsWith("proc_") && !process.env.RUNNER_URL))) ||
      process.env.RUNNER_FORCE_LOCAL === "true"
  );

  return {
    hostname: subdomain,
    targetPort,
    status,
    upstreamUrl: `http://127.0.0.1:${targetPort}`,
    isLocal,
    runnerId: (latest as any)?.runnerId ?? undefined,
    runnerUrl: (latest as any)?.runnerUrl ?? undefined,
    ...(() => {
      const ports = parseReplicaPorts((latest as any)?.replicaPorts).filter((p) => p !== targetPort);
      return ports.length
        ? { upstreams: replicaUpstreams([targetPort, ...ports], { runnerId: (latest as any)?.runnerId ?? undefined, runnerUrl: (latest as any)?.runnerUrl ?? undefined }) }
        : {};
    })(),
    updatedAt: Date.now(),
  };
}
