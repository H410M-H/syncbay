/**
 * Verification Test: Two-tier Edge Service Registry + proxy.ts routing
 *
 * Validates (mocked fetch for Upstash REST, mocked globalThis.prisma for the DB tier):
 * 1. Write-through: registerServiceRouteAsync / removeServiceRouteAsync hit Upstash with Bearer auth.
 * 2. L1 TTL: ACTIVE entries are served from L1 for 15s, then re-hydrated from L2.
 * 3. Upstash hydration: a route written by "another process" is picked up on an L1 miss.
 * 4. Negative cache: unknown hosts are not re-queried for 5s.
 * 5. DB fallback: without Upstash, routes resolve through resolveServiceRouteFromDb();
 *    with Upstash, a miss there falls through to the DB.
 * 6. Stale-on-error: an L2 outage serves the last known L1 entry.
 * 7. BUILDING → ACTIVE: proxy serves the splash while BUILDING and switches to the
 *    upstream within ~2s of the DB flipping to ACTIVE.
 * 8. proxy host rules: Amplify preview hosts, IPs and unknown custom domains pass through;
 *    /api/deployments is never rewritten on service hosts; verified custom domains route.
 */

import assert from "node:assert";
import { NextRequest } from "next/server";
import {
  registerServiceRouteAsync,
  removeServiceRouteAsync,
  resolveServiceRoute,
  clearServiceRoutes,
  getL2Store,
  UpstashRestStore,
} from "../src/lib/edge/service-registry";
import { proxy, tenantUpstreamPathname } from "../src/proxy";
import { imageProxyKey, serveLinkedBucketImage } from "../src/lib/edge/image-fallback";

// ─── Controllable clock ──────────────────────────────────────────────────────
const realNow = Date.now.bind(Date);
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;
const advance = (ms: number) => {
  clockOffset += ms;
};

// ─── Mock Upstash REST ───────────────────────────────────────────────────────
const UPSTASH_URL = "https://upstash.mock.local";
const UPSTASH_TOKEN = "upstash-test-token";
const redis = new Map<string, string>();
const redisSets = new Map<string, Set<string>>();
let upstashCalls: any[][] = [];
let upstashDown = false;

function runCommand(cmd: any[]): any {
  const [op, ...args] = cmd;
  switch (String(op).toUpperCase()) {
    case "MGET":
      return args.map((k: string) => redis.get(k) ?? null);
    case "SET":
      redis.set(args[0], args[1]);
      return "OK";
    case "DEL":
      return redis.delete(args[0]) ? 1 : 0;
    case "SADD": {
      const set = redisSets.get(args[0]) ?? new Set<string>();
      set.add(args[1]);
      redisSets.set(args[0], set);
      return 1;
    }
    case "SREM":
      return redisSets.get(args[0])?.delete(args[1]) ? 1 : 0;
    default:
      throw new Error(`unsupported command ${op}`);
  }
}

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input.url;
  if (new URL(url).origin === new URL(UPSTASH_URL).origin) {
    if (upstashDown) throw new Error("ECONNREFUSED upstash");
    const auth = new Headers(init?.headers).get("authorization");
    assert.strictEqual(auth, `Bearer ${UPSTASH_TOKEN}`, "Upstash requests carry the Bearer token");
    const body = JSON.parse(init.body);
    const pipeline = url.endsWith("/pipeline");
    const commands: any[][] = pipeline ? body : [body];
    upstashCalls.push(...commands);
    const results = commands.map((c) => ({ result: runCommand(c) }));
    return new Response(JSON.stringify(pipeline ? results : results[0]), { status: 200 });
  }
  if ((url.includes("runner.example.test") || url.includes("127.0.0.1")) && url.includes("/api/images/")) {
    const status = (globalThis as any).__imageUpstreamStatus ?? 200;
    return new Response(status === 200 ? "webp-bytes" : JSON.stringify({ error: "Failed to fetch image" }), {
      status,
      headers: { "content-type": status === 200 ? "image/webp" : "application/json" },
    });
  }
  return originalFetch(input, init);
}) as typeof fetch;

// ─── Mock Prisma ─────────────────────────────────────────────────────────────
const dbState = {
  calls: 0,
  domains: [] as any[],
  services: [] as any[],
};

function matchHostname(cond: any, hostname: string): boolean {
  if (typeof cond === "string") return cond === hostname;
  if (Array.isArray(cond?.in)) return cond.in.includes(hostname);
  if (cond?.startsWith) return hostname.startsWith(cond.startsWith);
  return false;
}

(globalThis as any).prisma = {
  domain: {
    findFirst: async ({ where }: any) => {
      dbState.calls++;
      if (where.serviceId) return dbState.domains.find((d) => d.serviceId === where.serviceId && d.isGenerated) ?? null;
      const domain = dbState.domains.find((d) => {
        if (where.OR) return where.OR.some((c: any) => matchHostname(c.hostname, d.hostname));
        return matchHostname(where.hostname, d.hostname) && (!where.status || where.status === d.status);
      });
      if (!domain) return null;
      return { ...domain, service: dbState.services.find((s) => s.id === domain.serviceId) ?? null };
    },
    findUnique: async ({ where }: any) => {
      const d = dbState.domains.find((x) => x.hostname === where.hostname);
      return d ? { ...d, service: dbState.services.find((s) => s.id === d.serviceId) ?? null } : null;
    },
    create: async ({ data }: any) => { const d = { id: `dom_${dbState.domains.length + 1}`, ...data }; dbState.domains.push(d); return d; },
    update: async ({ where, data }: any) => { const d = dbState.domains.find((x) => x.id === where.id); Object.assign(d, data); return d; },
  },
  service: {
    findFirst: async ({ where }: any) => {
      dbState.calls++;
      return (
        dbState.services.find(
          (s) =>
            (where.id && where.id === s.id) ||
            (where.OR || []).some((c: any) => (c.id && c.id === s.id) || (typeof c.name === "string" && c.name === s.name))
        ) ?? null
      );
    },
    findMany: async () => dbState.services.filter((s) => !s.deletedAt),
  },
  deployment: {
    findUnique: async () => null,
    // Live-version lookup behind the newest-deployments window (resolve.ts).
    findFirst: async ({ where }: any) => {
      const svc = dbState.services.find((x) => x.id === where.serviceId);
      const all = [...(svc?.deployments || []), ...(svc?.olderDeployments || [])];
      return all.find((d) => d.status === where.status && d.assignedPort) ?? null;
    },
  },
};

function setEnv(opts: { upstash: boolean; db: boolean }) {
  if (opts.upstash) {
    process.env.UPSTASH_REDIS_REST_URL = UPSTASH_URL;
    process.env.UPSTASH_REDIS_REST_TOKEN = UPSTASH_TOKEN;
  } else {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  }
  if (opts.db) process.env.DATABASE_URL = "postgresql://mock:mock@localhost:5432/mock";
  else delete process.env.DATABASE_URL;
}

function reset() {
  clearServiceRoutes();
  redis.clear();
  redisSets.clear();
  upstashCalls = [];
  upstashDown = false;
  dbState.calls = 0;
  dbState.domains = [];
  dbState.services = [];
}

const key = (host: string) => UpstashRestStore.KEY_PREFIX + host;

function req(host: string, path = "/") {
  return new NextRequest(`http://${host}${path}`, { headers: { host } });
}

async function run() {
  console.log("================================================================================");
  console.log("        SYNCBAY TWO-TIER EDGE REGISTRY & PROXY VERIFICATION SUITE               ");
  console.log("================================================================================");
  delete process.env.RUNNER_URL;
  delete process.env.NEXTAUTH_URL;

  // ─── 1. Write-through ──────────────────────────────────────────────────────
  console.log("\n[1] Write-through to Upstash...");
  {
    reset();
    setEnv({ upstash: true, db: false });
    assert.strictEqual(getL2Store().kind, "upstash");
    await registerServiceRouteAsync("Web-Prod.Syncbay.App", 10001, "ACTIVE", "http://127.0.0.1:10001", true);
    const stored = JSON.parse(redis.get(key("web-prod.syncbay.app"))!);
    assert.strictEqual(stored.targetPort, 10001);
    assert.strictEqual(stored.isLocal, true);
    assert.ok(redisSets.get(UpstashRestStore.INDEX_KEY)?.has("web-prod.syncbay.app"), "host added to index set");
    const setCmd = upstashCalls.find((c) => c[0] === "SET")!;
    assert.deepStrictEqual(setCmd.slice(3), ["EX", String(7 * 24 * 60 * 60)], "SET uses EX expiry");

    await removeServiceRouteAsync("web-prod.syncbay.app");
    assert.strictEqual(redis.has(key("web-prod.syncbay.app")), false, "DEL removed key");
    assert.strictEqual(redisSets.get(UpstashRestStore.INDEX_KEY)?.has("web-prod.syncbay.app"), false);
    assert.strictEqual(await resolveServiceRoute("web-prod.syncbay.app"), null);
    console.log("  ✔ register/remove write through (SET EX + SADD / DEL + SREM, Bearer auth)");
  }

  // ─── 2 + 3. L1 TTL expiry and Upstash hydration ────────────────────────────
  console.log("\n[2] L1 TTL expiry & Upstash hydration...");
  {
    reset();
    setEnv({ upstash: true, db: false });
    // Written by another process: only present in Redis
    redis.set(
      key("api-prod.syncbay.app"),
      JSON.stringify({ hostname: "api-prod.syncbay.app", targetPort: 10002, status: "ACTIVE", upstreamUrl: "http://127.0.0.1:10002", updatedAt: 1 })
    );
    const first = await resolveServiceRoute("API-PROD.syncbay.app");
    assert.strictEqual(first?.targetPort, 10002, "hydrated from Upstash on L1 miss");
    assert.strictEqual(upstashCalls.filter((c) => c[0] === "MGET").length, 1);

    // Another process moves the port; L1 still serves the cached value within 15s
    redis.set(
      key("api-prod.syncbay.app"),
      JSON.stringify({ hostname: "api-prod.syncbay.app", targetPort: 10003, status: "ACTIVE", upstreamUrl: "http://127.0.0.1:10003", updatedAt: 2 })
    );
    advance(14_000);
    assert.strictEqual((await resolveServiceRoute("api-prod.syncbay.app"))?.targetPort, 10002, "L1 hit within TTL");
    assert.strictEqual(upstashCalls.filter((c) => c[0] === "MGET").length, 1, "no L2 call within TTL");

    advance(1_500);
    assert.strictEqual((await resolveServiceRoute("api-prod.syncbay.app"))?.targetPort, 10003, "re-hydrated after 15s TTL");
    assert.strictEqual(upstashCalls.filter((c) => c[0] === "MGET").length, 2);

    // .localhost alias resolves via the .syncbay.app key
    const alias = await resolveServiceRoute("api-prod.localhost");
    assert.strictEqual(alias?.targetPort, 10003, ".localhost alias hydrated from .syncbay.app key");
    console.log("  ✔ L1 serves for 15s, then re-hydrates from Upstash; aliases resolve");
  }

  // ─── 4. Negative cache ─────────────────────────────────────────────────────
  console.log("\n[3] Negative cache...");
  {
    reset();
    setEnv({ upstash: true, db: false });
    assert.strictEqual(await resolveServiceRoute("ghost.syncbay.app"), null);
    assert.strictEqual(await resolveServiceRoute("ghost.syncbay.app"), null);
    assert.strictEqual(upstashCalls.length, 1, "second miss answered from negative cache");
    advance(5_100);
    await resolveServiceRoute("ghost.syncbay.app");
    assert.strictEqual(upstashCalls.length, 2, "negative cache expires after 5s");
    await registerServiceRouteAsync("ghost.syncbay.app", 10004, "ACTIVE");
    assert.strictEqual((await resolveServiceRoute("ghost.syncbay.app"))?.targetPort, 10004, "register clears negative entry");
    console.log("  ✔ misses cached for 5s and cleared on register");
  }

  // ─── 5. DB fallback ────────────────────────────────────────────────────────
  console.log("\n[4] DB resolver fallback...");
  {
    reset();
    setEnv({ upstash: false, db: true });
    assert.strictEqual(getL2Store().kind, "db");
    dbState.services = [
      { id: "srv_web", name: "web", port: 10010, isPaused: false, deployments: [{ status: "ACTIVE", cfContainerId: "proc_1", runnerDriver: "local" }] },
      { id: "srv_shop", name: "shop", port: 10011, isPaused: false, deployments: [{ status: "ACTIVE", cfContainerId: "ctr_9", runnerDriver: "webhook" }] },
      { id: "srv_native_remote", name: "native-remote", port: 10012, isPaused: false, deployments: [{ status: "ACTIVE", assignedPort: 10012, cfContainerId: "proc_2", runnerDriver: "webhook" }] },
    ];
    dbState.domains = [
      { hostname: "web-production.syncbay.app", serviceId: "srv_web", status: "ACTIVE" },
      { hostname: "shop.example.com", serviceId: "srv_shop", status: "ACTIVE" },
      { hostname: "native-remote-production.syncbay.app", serviceId: "srv_native_remote", status: "ACTIVE" },
      { hostname: "pending.example.com", serviceId: "srv_shop", status: "PENDING" },
    ];

    const web = await resolveServiceRoute("web-production.syncbay.app");
    assert.strictEqual(web?.status, "ACTIVE");
    assert.strictEqual(web?.targetPort, 10010);
    assert.strictEqual(web?.isLocal, true, "proc_ container → isLocal");
    process.env.RUNNER_URL = "https://runner.example.test";
    const remoteProcess = await resolveServiceRoute("native-remote-production.syncbay.app");
    assert.strictEqual(remoteProcess?.isLocal, false, "remote proc_ deployments must route through RUNNER_URL");
    const remoteProxy = await proxy(req("native-remote-production.syncbay.app"));
    const remoteRewrite = remoteProxy.headers.get("x-middleware-rewrite") || "";
    assert.ok(remoteRewrite.startsWith("https://runner.example.test/"), `remote proc_ traffic must use the runner, got ${remoteRewrite}`);
    assert.ok(!remoteRewrite.includes("__sb_port"), "assigned port travels in the signed header, never the URL (RSC redirects leaked it to browsers)");
    delete process.env.RUNNER_URL;

    const shop = await resolveServiceRoute("SHOP.example.com");
    assert.strictEqual(shop?.targetPort, 10011, "verified custom domain resolves exactly");
    assert.strictEqual(await resolveServiceRoute("pending.example.com"), null, "unverified custom domain does not route");
    assert.strictEqual(await resolveServiceRoute("web.attacker.com"), null, "custom hosts never fuzzy-match service names");

    // Upstash configured but missing the key → DB fallback
    clearServiceRoutes();
    setEnv({ upstash: true, db: true });
    assert.strictEqual(getL2Store().kind, "upstash+db");
    const chained = await resolveServiceRoute("web-production.syncbay.app");
    assert.strictEqual(chained?.targetPort, 10010, "Upstash miss falls through to DB");
    assert.strictEqual(upstashCalls.filter((c) => c[0] === "MGET").length, 1);
    console.log("  ✔ DB resolver hydrates platform + verified custom domains; Upstash miss falls back to DB");
  }

  // ─── 6. Stale on error ─────────────────────────────────────────────────────
  console.log("\n[5] Stale-on-error...");
  {
    reset();
    setEnv({ upstash: true, db: false });
    await registerServiceRouteAsync("stale.syncbay.app", 10020, "ACTIVE");
    advance(16_000);
    upstashDown = true;
    const stale = await resolveServiceRoute("stale.syncbay.app");
    assert.strictEqual(stale?.targetPort, 10020, "L2 outage serves last known route");
    console.log("  ✔ L2 outage serves the stale L1 entry");
  }

  // ─── 7. BUILDING → ACTIVE through proxy ────────────────────────────────────
  console.log("\n[6] BUILDING → ACTIVE transition via proxy...");
  {
    reset();
    setEnv({ upstash: false, db: true });
    const deployment = { status: "BUILDING", cfContainerId: "proc_x" };
    dbState.services = [{ id: "srv_api", name: "api", port: 10030, isPaused: false, deployments: [deployment] }];
    dbState.domains = [{ hostname: "api-staging.syncbay.app", serviceId: "srv_api", status: "ACTIVE" }];

    const building = await proxy(req("api-staging.syncbay.app", "/dashboard"));
    const splash = building.headers.get("x-middleware-rewrite") || "";
    assert.ok(splash.includes("/service-preview/api-staging"), `BUILDING → splash, got ${splash}`);
    assert.ok(splash.includes("status=BUILDING"));

    const health = await proxy(req("api-staging.syncbay.app", "/health"));
    assert.strictEqual(health.status, 503, "/health is 503 while BUILDING");

    deployment.status = "ACTIVE";
    advance(1_000);
    const stillCached = await proxy(req("api-staging.syncbay.app", "/dashboard"));
    assert.ok((stillCached.headers.get("x-middleware-rewrite") || "").includes("/service-preview/"), "non-ACTIVE cached ≤2s");

    advance(1_100);
    const active = await proxy(req("api-staging.syncbay.app", "/dashboard"));
    const upstream = active.headers.get("x-middleware-rewrite") || "";
    assert.ok(upstream.includes("10030") && upstream.includes("/dashboard"), `ACTIVE → upstream, got ${upstream}`);
    const okHealth = await proxy(req("api-staging.syncbay.app", "/health"));
    assert.strictEqual(okHealth.status, 200, "/health is 200 once ACTIVE");

    const callsAfterActive = dbState.calls;
    advance(10_000);
    // /dashboard (private, rewrite path): "/" now fetch-throughs for the
    // anonymous HTML micro-cache, and that upstream wait lets the debounced
    // activity DB write land, which is not a route-registry lookup.
    await proxy(req("api-staging.syncbay.app", "/dashboard"));
    assert.strictEqual(dbState.calls, callsAfterActive, "ACTIVE route served from L1 for 15s");
    console.log("  ✔ splash while BUILDING, upstream within ~2s of ACTIVE, ACTIVE cached 15s");
  }

  // ─── 8. Host rules ─────────────────────────────────────────────────────────
  console.log("\n[7] proxy service-host restrictions...");
  {
    // Flush the fire-and-forget activity write from section 6 before
    // resetting the DB-call counter, or it can land after reset().
    await new Promise((r) => setTimeout(r, 25));
    reset();
    setEnv({ upstash: false, db: true });
    dbState.services = [{ id: "srv_shop", name: "shop", port: 10040, isPaused: false, deployments: [{ status: "ACTIVE" }] }];
    dbState.domains = [{ hostname: "shop.example.com", serviceId: "srv_shop", status: "ACTIVE" }];

    for (const host of ["main.d123.amplifyapp.com", "preview.vercel.app", "10.0.0.5", "localhost", "www.syncbay.app"]) {
      const res = await proxy(req(host, "/dashboard"));
      assert.strictEqual(res.headers.get("x-middleware-rewrite"), null, `${host} must pass through`);
    }
    assert.strictEqual(dbState.calls, 0, "control-plane / Amplify and Vercel preview / IP hosts never hit the registry");
    const queryHostSpoof = await proxy(req("www.syncbay.app", "/?__sb_host=shop.example.com"));
    assert.strictEqual(queryHostSpoof.headers.get("x-middleware-rewrite"), null, "query parameters cannot spoof a customer host");
    assert.strictEqual(dbState.calls, 0, "www.syncbay.app query spoof never hits the registry");

    const unknown = await proxy(req("random.example.org", "/"));
    assert.strictEqual(unknown.headers.get("x-middleware-rewrite"), null, "unregistered custom domain passes through");

    const custom = await proxy(req("shop.example.com", "/cart"));
    assert.ok((custom.headers.get("x-middleware-rewrite") || "").includes("10040"), "verified custom domain routes upstream");
    const customSbHost = await proxy(req("shop.example.com", "/cart?__sb_host=evil.example.com&keep=1"));
    const customRewrite = customSbHost.headers.get("x-middleware-rewrite") || "";
    assert.ok(!customRewrite.includes("__sb_host"), "__sb_host is stripped before the customer upstream");
    assert.ok(customRewrite.includes("keep=1"), "other query params still reach the customer upstream");

    await registerServiceRouteAsync("logs-app.syncbay.app", 10050, "BUILDING");
    const previewSbHost = await proxy(req("logs-app.syncbay.app", "/?__sb_host=evil.example.com"));
    const previewRewrite = previewSbHost.headers.get("x-middleware-rewrite") || "";
    assert.ok(previewRewrite.includes("/service-preview/"), "BUILDING service rewrites to preview");
    assert.ok(!previewRewrite.includes("__sb_host"), "__sb_host is stripped from the preview rewrite");
    const sse = await proxy(req("logs-app.syncbay.app", "/api/deployments/dep_1/logs/stream"));
    assert.strictEqual(sse.headers.get("x-middleware-rewrite"), null, "/api/deployments bypasses rewrite on service hosts");
    const wake = await proxy(req("logs-app.syncbay.app", "/api/v1/services/wake"));
    assert.strictEqual(wake.headers.get("x-middleware-rewrite"), null, "/api/v1/services/wake bypasses rewrite");
    // Tenant /api/* belongs to the deployed app, not the platform handlers:
    // an ACTIVE service's own tRPC/auth routes rewrite to its upstream…
    for (const path of ["/api/trpc/product.getAll", "/api/auth/session", "/api/webhooks/stripe", "/api/gmc/feed"]) {
      const res = await proxy(req("shop.example.com", path));
      const rewrite = res.headers.get("x-middleware-rewrite") || "";
      assert.ok(rewrite.includes("10040") && rewrite.includes(path), `tenant ${path} routes upstream, got ${rewrite}`);
    }
    // …while the same paths on the control plane pass through untouched,
    // and a non-ACTIVE service's API gets the splash, not platform tRPC.
    const platformTrpc = await proxy(req("www.syncbay.app", "/api/trpc/service.list"));
    assert.strictEqual(platformTrpc.headers.get("x-middleware-rewrite"), null, "control-plane /api/trpc passes through");
    const buildingApi = await proxy(req("logs-app.syncbay.app", "/api/trpc/product.getAll"));
    assert.ok(
      (buildingApi.headers.get("x-middleware-rewrite") || "").includes("/service-preview/"),
      "BUILDING service /api/* rewrites to preview, not platform tRPC"
    );

    // Tenant path fidelity + isolation: /backend/* (Django), trailing
    // slashes and image paths reach the owning tenant exactly; cdn-cgi
    // image URLs collapse to the tenant's own inner image path, and an
    // absolute pre-migration source never leaves the tenant upstream.
    for (const path of ["/backend/health/", "/backend/routes/"]) {
      const res = await proxy(req("shop.example.com", path));
      const rewrite = res.headers.get("x-middleware-rewrite") || "";
      assert.ok(rewrite.includes("10040") && rewrite.endsWith(path), `tenant ${path} exact upstream, got ${rewrite}`);
    }
    // Tenant image paths fetch through to the owning tenant (linked-bucket
    // fallback only on tenant 5xx; see section [11]).
    const tenantImage = await proxy(req("shop.example.com", "/api/images/products/x.webp"));
    assert.strictEqual(tenantImage.status, 200, "tenant image route served by owning tenant");
    assert.strictEqual(tenantImage.headers.get("x-syncbay-edge"), "tenant-image");
    assert.strictEqual(tenantUpstreamPathname("/backend/health/"), "/backend/health/");
    assert.strictEqual(
      tenantUpstreamPathname("/cdn-cgi/image/width=400,quality=80/api/images/products/x.webp"),
      "/api/images/products/x.webp"
    );
    assert.strictEqual(
      tenantUpstreamPathname("/cdn-cgi/image/width=400/https://old.example/api/images/products/x.webp"),
      "/api/images/products/x.webp"
    );
    const cdn = await proxy(
      req("shop.example.com", "/cdn-cgi/image/width=400/https://old.example/api/images/products/x.webp")
    );
    assert.strictEqual(cdn.status, 200, "cdn-cgi image collapses to tenant image route");
    assert.strictEqual(cdn.headers.get("x-syncbay-edge"), "tenant-image", "cdn-cgi image stays on tenant upstream, never old.example");
    console.log("  \u2714 tenant /backend, trailing-slash and cdn-cgi image paths stay isolated");
    console.log("  ✔ only *.syncbay.app, *.localhost and registered custom domains are service hosts");
  }

  // ─── 9. Registry self-heal: missing generated Domain row ────────────────
  console.log("\n[8] Missing generated Domain row self-heals (registry persistence)...");
  {
    reset();
    setEnv({ upstash: false, db: true });
    dbState.services = [
      { id: "srv_legacy", name: "emochipk", port: 10060, isPaused: false, environment: { name: "production" }, deployments: [{ status: "ACTIVE", assignedPort: 10060, runnerDriver: "webhook" }] },
      { id: "srv_other", name: "emochipk", port: 10061, isPaused: false, environment: { name: "staging" }, deployments: [{ status: "ACTIVE", assignedPort: 10061, runnerDriver: "webhook" }] },
    ];
    dbState.domains = []; // legacy service: route lived only in memory/Redis
    const healed = await resolveServiceRoute("emochipk-production.syncbay.app");
    assert.strictEqual(healed?.status, "ACTIVE", "exact generated host resolves despite missing Domain row");
    assert.strictEqual(healed?.targetPort, 10060);
    assert.ok(dbState.domains.some((d) => d.hostname === "emochipk-production.syncbay.app" && d.serviceId === "srv_legacy" && d.isGenerated), "Domain row claimed and persisted");
    assert.strictEqual(await resolveServiceRoute("emochipk-prod.syncbay.app"), null, "near-miss host still 404s (no fuzzy match)");
    console.log("  ✔ exact generated host claims its Domain row; near-miss stays unknown");
  }

  // ─── 9b. Self-heal: duplicate owners / suffixed primary / stale Redis ────
  console.log("\n[8b] Self-heal duplicate owners, suffixed primary, stale Redis route...");
  {
    reset();
    setEnv({ upstash: false, db: true });
    dbState.services = [
      { id: "srv_dead", name: "spotter", port: 10062, isPaused: false, environment: { name: "production" }, deployments: [{ status: "FAILED", assignedPort: null, runnerDriver: "webhook" }] },
      { id: "srv_live", name: "spotter", port: 10063, isPaused: false, environment: { name: "production" }, deployments: [{ status: "ACTIVE", assignedPort: 10063, runnerDriver: "webhook" }] },
    ];
    dbState.domains = [];
    const healed = await resolveServiceRoute("spotter-production.syncbay.app");
    assert.strictEqual(healed?.targetPort, 10063, "duplicate owners narrow to the single live service");
    assert.ok(dbState.domains.some((d) => d.hostname === "spotter-production.syncbay.app" && d.serviceId === "srv_live"));
  }
  {
    reset();
    setEnv({ upstash: false, db: true });
    dbState.services = [
      { id: "srv_sfx", name: "emochipk", port: 10064, isPaused: false, environment: { name: "production" }, deployments: [{ status: "ACTIVE", assignedPort: 10064, runnerDriver: "webhook" }] },
    ];
    dbState.domains = [
      { id: "dom_sfx", hostname: "emochipk-production-abcd.syncbay.app", serviceId: "srv_sfx", isGenerated: true, status: "ACTIVE" },
    ];
    const healed = await resolveServiceRoute("emochipk-production.syncbay.app");
    assert.strictEqual(healed?.targetPort, 10064, "canonical host reclaimed when primary row is suffixed");
    assert.ok(dbState.domains.some((d) => d.hostname === "emochipk-production.syncbay.app" && d.serviceId === "srv_sfx" && d.status === "ACTIVE"));
  }
  {
    reset();
    setEnv({ upstash: true, db: true });
    dbState.services = [];
    dbState.domains = [];
    redis.set(
      key("spotter-production.syncbay.app"),
      JSON.stringify({ hostname: "spotter-production.syncbay.app", targetPort: 10065, status: "ACTIVE", upstreamUrl: "http://127.0.0.1:10065", updatedAt: 1 })
    );
    const stale = await resolveServiceRoute("spotter-production.syncbay.app");
    assert.strictEqual(stale?.targetPort, 10065, "aged Redis route survives a DB revalidation miss");
    console.log("  ✔ duplicate-owner, suffixed-primary and stale-Redis reclaims resolve");
  }

  // ─── 10. Live version behind >8 failed retries ───────────────────────────
  console.log("\n[9] ACTIVE version behind 9 FAILED retries still routes...");
  {
    reset();
    setEnv({ upstash: false, db: true });
    // Resolver window is the newest 8 deployments; emochipk had 9 failed v4
    // attempts, pushing its still-running ACTIVE version out of the window —
    // the host answered 502 FAILED while the container was up.
    dbState.services = [
      {
        id: "srv_shop9", name: "shop9", port: 10070, isPaused: false,
        deployments: Array.from({ length: 9 }, () => ({ status: "FAILED", assignedPort: null, runnerDriver: "webhook" })),
        olderDeployments: [{ status: "ACTIVE", assignedPort: 10070, runnerDriver: "webhook" }],
      },
    ];
    dbState.domains = [{ hostname: "shop9-production.syncbay.app", serviceId: "srv_shop9", status: "ACTIVE" }];
    const route = await resolveServiceRoute("shop9-production.syncbay.app");
    assert.strictEqual(route?.status, "ACTIVE", "live version found beyond the newest-8 window");
    assert.strictEqual(route?.targetPort, 10070);
    console.log("  ✔ failed retries do not evict the live version from routing");
  }

  // ─── 11. Host-scoped tenant cache isolation ───────────────────────────────
  console.log("\n[10] Tenant root cache isolation (host-scoped rewrite key)...");
  {
    reset();
    setEnv({ upstash: false, db: true });
    process.env.RUNNER_URL = "https://runner.example.test";
    dbState.services = [
      { id: "srv_a", name: "alpha", port: 10080, isPaused: false, deployments: [{ status: "ACTIVE", assignedPort: 10080, runnerDriver: "webhook" }] },
      { id: "srv_b", name: "beta", port: 10081, isPaused: false, deployments: [{ status: "ACTIVE", assignedPort: 10081, runnerDriver: "webhook" }] },
    ];
    dbState.domains = [
      { hostname: "alpha-production.syncbay.app", serviceId: "srv_a", status: "ACTIVE" },
      { hostname: "beta-production.syncbay.app", serviceId: "srv_b", status: "ACTIVE" },
    ];
    // Both tenants rewrite to the same runner URL + pathname; only headers
    // differed, so the shared CDN/Next cache served the first tenant's `/`
    // (portfolio, Age/X-Nextjs-Cache HIT) on every tenant host while ?cb=…
    // reached each tenant. The rewrite target must carry the tenant host.
    const rootA = await proxy(req("alpha-production.syncbay.app", "/"));
    const rootB = await proxy(req("beta-production.syncbay.app", "/"));
    const rewriteA = rootA.headers.get("x-middleware-rewrite") || "";
    const rewriteB = rootB.headers.get("x-middleware-rewrite") || "";
    assert.ok(rewriteA.includes("__sb_host=alpha-production.syncbay.app"), `alpha root cache key host-scoped, got ${rewriteA}`);
    assert.ok(rewriteB.includes("__sb_host=beta-production.syncbay.app"), `beta root cache key host-scoped, got ${rewriteB}`);
    assert.notStrictEqual(rewriteA, rewriteB, "tenant root rewrites must not share a cache key");
    // A visitor-supplied __sb_host is overwritten, never trusted.
    const spoof = await proxy(req("alpha-production.syncbay.app", "/?__sb_host=beta-production.syncbay.app"));
    const spoofRewrite = spoof.headers.get("x-middleware-rewrite") || "";
    assert.ok(spoofRewrite.includes("__sb_host=alpha-production.syncbay.app"), `spoofed __sb_host overwritten, got ${spoofRewrite}`);
    assert.ok(!spoofRewrite.includes("beta-production"), "visitor cannot key into another tenant's cache entry");
    // Document cache policy applies to curl/bot Accept too, not just browsers.
    assert.strictEqual(rootA.headers.get("cache-control"), "private, no-cache, must-revalidate", "extensionless root is private/no-cache for any Accept");
    // Tenant APIs keep the app's own Cache-Control (host key isolates them).
    const api = await proxy(req("alpha-production.syncbay.app", "/api/trpc/product.getAll"));
    assert.ok((api.headers.get("x-middleware-rewrite") || "").includes("__sb_host=alpha-production.syncbay.app"), "tenant API rewrite host-scoped");
    assert.notStrictEqual(api.headers.get("cache-control"), "private, no-cache, must-revalidate", "tenant API cache policy stays the app's");
    // Health/status answers are never shared-cached across tenants.
    const health = await proxy(req("alpha-production.syncbay.app", "/health"));
    assert.strictEqual(health.headers.get("cache-control"), "no-store", "/health is no-store");
    delete process.env.RUNNER_URL;
    console.log("  ✔ tenant rewrites carry a host-scoped cache key; documents private, health no-store");
  }

  // ─── 12. Tenant image proxy fallback to linked bucket ───────────────────
  console.log("\n[11] Tenant /api/images fallback to linked bucket...");
  {
    // Key extraction/validation: exact image-proxy paths only, no traversal.
    assert.strictEqual(imageProxyKey("/api/images/products/a.webp"), "products/a.webp");
    assert.strictEqual(imageProxyKey("/api/images/products/my%20photo.webp"), "products/my photo.webp");
    assert.strictEqual(imageProxyKey("/api/images/../secret"), null, "traversal rejected");
    assert.strictEqual(imageProxyKey("/api/images/products/%2e%2e/secret"), null, "encoded traversal rejected");
    assert.strictEqual(imageProxyKey("/api/images/"), null);
    assert.strictEqual(imageProxyKey("/api/trpc/product.getAll"), null, "non-image API untouched");

    // Linked-bucket serve: exact host -> owning service's project buckets only.
    const tried: string[] = [];
    const fakeDb = {
      domain: {
        findFirst: async ({ where }: any) =>
          where.hostname === "shop-production.syncbay.app"
            ? { hostname: where.hostname, service: { environment: { projectId: "proj_shop" } } }
            : null,
      },
      bucket: {
        findMany: async ({ where }: any) =>
          where.projectId === "proj_shop" ? [{ r2BucketRef: "sb-bkt-shop" }] : [{ r2BucketRef: "sb-bkt-other" }],
      },
    };
    const hit = await serveLinkedBucketImage("shop-production.syncbay.app", "products/a.webp", {
      db: fakeDb,
      getObject: async (bucketRef: string, key: string) => {
        tried.push(`${bucketRef}:${key}`);
        return { body: null, contentType: "image/webp", contentLength: 10, etag: '"e1"' };
      },
    });
    assert.strictEqual(hit?.bucketRef, "sb-bkt-shop", "served from owning project's bucket");
    assert.strictEqual(hit?.contentType, "image/webp");
    assert.deepStrictEqual(tried, ["sb-bkt-shop:products/a.webp"], "other tenants' buckets never consulted");
    const miss = await serveLinkedBucketImage("unknown.syncbay.app", "products/a.webp", {
      db: fakeDb,
      getObject: async () => ({ body: null, contentType: "image/webp" }),
    });
    assert.strictEqual(miss, null, "unknown host gets no bucket fallback");

    // Proxy fetch-through: working tenant image route passes through;
    // tenant 500 with no linked bucket returns the tenant's 500 unchanged.
    reset();
    setEnv({ upstash: false, db: true });
    process.env.RUNNER_URL = "https://runner.example.test";
    dbState.services = [
      { id: "srv_img", name: "img", port: 10090, isPaused: false, deployments: [{ status: "ACTIVE", assignedPort: 10090, runnerDriver: "webhook" }] },
    ];
    dbState.domains = [{ hostname: "img-production.syncbay.app", serviceId: "srv_img", status: "ACTIVE" }];
    (globalThis as any).__imageUpstreamStatus = 200;
    const ok = await proxy(req("img-production.syncbay.app", "/api/images/products/a.webp"));
    assert.strictEqual(ok.status, 200, "working tenant image route passes through");
    assert.strictEqual(ok.headers.get("x-syncbay-edge"), "tenant-image");
    assert.strictEqual(await ok.text(), "webp-bytes");
    (globalThis as any).__imageUpstreamStatus = 500;
    const broken = await proxy(req("img-production.syncbay.app", "/api/images/products/a.webp"));
    assert.strictEqual(broken.status, 500, "no linked bucket: tenant 500 preserved, not masked");
    delete (globalThis as any).__imageUpstreamStatus;
    delete process.env.RUNNER_URL;
    console.log("  ✔ image key validation, project-scoped bucket fallback, tenant passthrough");
  }

  console.log("\n================================================================================");
  console.log("🎉 ALL EDGE REGISTRY & PROXY CHECKS PASSED");
  console.log("================================================================================");
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌ TEST RUN FAILED:", err);
    process.exit(1);
  });
