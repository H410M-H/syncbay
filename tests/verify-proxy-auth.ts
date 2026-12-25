/**
 * Verification: signed runner proxy headers (src/lib/edge/proxy-auth.ts).
 *
 * 1. `runnerProxyHeaders()` round-trips with the runner's own verifier (runner/src/proxy-auth.ts):
 *    same canonical string, bound to the port and secret, ±5 min.
 * 2. Secret resolution follows `readRunnerSecret()` (RUNNER_WEBHOOK_SECRET → RUNNER_SECRET →
 *    SYNCBAY_WEBHOOK_SECRET; dev default; none in production → no token).
 * 3. src/proxy.ts: an ACTIVE route behind RUNNER_URL is rewritten with a token for its own port;
 *    visitor-supplied x-target-port / x-syncbay-proxy-auth / __sb_port never survive; a local
 *    (in-process) upstream gets no token.
 * 4. The engine probe (resolveProbeTargets) signs with the webhook driver's own secret.
 *
 * Pure: no database, no network (L1 registry only).
 */

import assert from "node:assert";
import { NextRequest } from "next/server";
import { PROXY_AUTH_HEADER, proxyAuthToken, runnerProxyHeaders, stripRunnerProxyHeaders } from "../src/lib/edge/proxy-auth";
import { verifyProxyAuth } from "../runner/src/proxy-auth.ts";

for (const k of ["DATABASE_URL", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "RUNNER_WEBHOOK_SECRET", "SYNCBAY_WEBHOOK_SECRET", "NEXTAUTH_URL"]) {
  delete process.env[k];
}
const SECRET = "verify-proxy-auth-secret";
process.env.RUNNER_SECRET = SECRET;
const env = process.env as Record<string, string | undefined>;

let passed = 0;
async function step(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  ✔ ${name}`);
}

/** Request headers the rewrite forwards upstream (Next's x-middleware-request-* override set). */
function forwardedHeaders(res: Response): Map<string, string> {
  const names = (res.headers.get("x-middleware-override-headers") || "").split(",").filter(Boolean);
  return new Map(names.map((n) => [n, res.headers.get(`x-middleware-request-${n}`) || ""]));
}

async function run() {
  console.log("Signed runner proxy headers");

  await step("runnerProxyHeaders ↔ runner verifyProxyAuth round-trip (port + secret bound, ±5 min)", () => {
    const now = Date.now();
    const h = runnerProxyHeaders(10123, { secret: SECRET, now });
    assert.strictEqual(h["x-target-port"], "10123");
    assert.match(h[PROXY_AUTH_HEADER], /^v1\.\d+\.[a-f0-9]{64}$/);
    assert.strictEqual(verifyProxyAuth(SECRET, 10123, h[PROXY_AUTH_HEADER], now), true);
    assert.strictEqual(verifyProxyAuth(SECRET, 10124, h[PROXY_AUTH_HEADER], now), false, "other port");
    assert.strictEqual(verifyProxyAuth("nope", 10123, h[PROXY_AUTH_HEADER], now), false, "other secret");
    assert.strictEqual(verifyProxyAuth(SECRET, 10123, h[PROXY_AUTH_HEADER], now + 299_000), true);
    assert.strictEqual(verifyProxyAuth(SECRET, 10123, h[PROXY_AUTH_HEADER], now + 301_000), false, "expired");
    assert.strictEqual(proxyAuthToken(SECRET, 10123, now), h[PROXY_AUTH_HEADER]);
  });

  await step("secret resolution: env chain, dev default, none in production", () => {
    const viaEnv = runnerProxyHeaders(10200);
    assert.ok(verifyProxyAuth(SECRET, 10200, viaEnv[PROXY_AUTH_HEADER]), "RUNNER_SECRET");
    env.RUNNER_WEBHOOK_SECRET = "webhook-first";
    assert.ok(verifyProxyAuth("webhook-first", 10200, runnerProxyHeaders(10200)[PROXY_AUTH_HEADER]), "RUNNER_WEBHOOK_SECRET wins");
    delete env.RUNNER_WEBHOOK_SECRET;
    delete env.RUNNER_SECRET;
    assert.ok(verifyProxyAuth("syncbay-runner-secret", 10200, runnerProxyHeaders(10200)[PROXY_AUTH_HEADER]), "dev default");
    const prev = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      assert.deepStrictEqual(runnerProxyHeaders(10200), { "x-target-port": "10200" }, "no secret in production → no token, no throw");
    } finally {
      env.NODE_ENV = prev;
      env.RUNNER_SECRET = SECRET;
    }
  });

  await step("stripRunnerProxyHeaders removes visitor routing headers only", () => {
    const h = stripRunnerProxyHeaders(new Headers({ "x-target-port": "5432", [PROXY_AUTH_HEADER]: "v1.1.aa", "x-syncbay-port": "1", accept: "text/html" }));
    assert.deepStrictEqual([...h.keys()], ["accept"]);
  });

  const { registerServiceRoute, clearServiceRoutes } = await import("../src/lib/edge/service-registry");
  const { proxy } = await import("../src/proxy");
  clearServiceRoutes();
  env.RUNNER_URL = "https://runner.example.test";

  await step("edge rewrite via RUNNER_URL: token for the route's port; forged headers and __sb_port dropped", async () => {
    registerServiceRoute("web-prod.syncbay.app", 10555, "ACTIVE", "http://127.0.0.1:10555", false);
    const forged = new NextRequest("http://web-prod.syncbay.app/cart?x=1&__sb_port=5432", {
      headers: {
        host: "web-prod.syncbay.app",
        "x-target-port": "5432",
        "x-syncbay-port": "5432",
        [PROXY_AUTH_HEADER]: proxyAuthToken(SECRET, 5432),
        cookie: "next-auth.session-token=secret; theme=dark",
      },
    });
    const res = await proxy(forged);
    const rewrite = new URL(res.headers.get("x-middleware-rewrite") || "");
    assert.strictEqual(rewrite.origin, "https://runner.example.test");
    assert.strictEqual(rewrite.pathname, "/cart");
    assert.deepStrictEqual(rewrite.searchParams.getAll("__sb_port"), [], "no __sb_port in rewrite URL (signed header carries the port; query leaked into browser via RSC redirects)");
    assert.strictEqual(rewrite.searchParams.get("x"), "1");
    const fwd = forwardedHeaders(res);
    assert.strictEqual(fwd.get("x-target-port"), "10555");
    assert.strictEqual(fwd.get("x-syncbay-port"), "10555");
    assert.ok(verifyProxyAuth(SECRET, 10555, fwd.get(PROXY_AUTH_HEADER)), "edge token verifies on the runner for 10555");
    assert.ok(!verifyProxyAuth(SECRET, 5432, fwd.get(PROXY_AUTH_HEADER)), "the visitor's token is gone");
    assert.strictEqual(fwd.get("cookie"), "theme=dark", "platform cookies still stripped");
  });

  await step("local (in-process) upstream: no token is sent to the app", async () => {
    registerServiceRoute("local-prod.syncbay.app", 10666, "ACTIVE", "http://127.0.0.1:10666", true);
    const res = await proxy(
      new NextRequest("http://local-prod.syncbay.app/", { headers: { host: "local-prod.syncbay.app", [PROXY_AUTH_HEADER]: "v1.1.forged" } })
    );
    const rewrite = new URL(res.headers.get("x-middleware-rewrite") || "");
    assert.strictEqual(rewrite.host, "127.0.0.1:10666");
    const fwd = forwardedHeaders(res);
    assert.strictEqual(fwd.get(PROXY_AUTH_HEADER), undefined);
    assert.strictEqual(fwd.get("x-target-port"), "10666");
  });

  await step("customer asset paths proxy to the app; control-plane/splash assets pass through", async () => {
    // Regression: the middleware matcher used to exclude _next/static,
    // _next/image and favicon.ico on every host, so deployed Next.js apps
    // rendered unstyled (their CSS/JS never reached this proxy).
    const { config } = await import("../src/middleware");
    assert.ok(
      !config.matcher.some((m) => m.includes("_next/static") || m.includes("_next/image") || m.includes("favicon")),
      "matcher must not exclude asset paths (it is host-blind)"
    );
    registerServiceRoute("web-prod.syncbay.app", 10555, "ACTIVE", "http://127.0.0.1:10555", false);
    for (const asset of [
      "/_next/static/css/app.css",
      "/_next/static/chunks/main.js",
      "/_next/image?url=%2Fmsns.png&w=640&q=75",
      "/favicon.ico",
      "/fonts/inter.woff2",
    ]) {
      const res = await proxy(
        new NextRequest(`http://web-prod.syncbay.app${asset}`, {
          headers: { host: "web-prod.syncbay.app", accept: "*/*", "accept-encoding": "gzip, deflate, br, zstd" },
        })
      );
      const rewrite = new URL(res.headers.get("x-middleware-rewrite") || "");
      assert.strictEqual(rewrite.origin, "https://runner.example.test", asset);
      assert.strictEqual(rewrite.pathname, asset.split("?")[0], asset);
      const fwd = forwardedHeaders(res);
      assert.strictEqual(fwd.get("x-target-port"), "10555", asset);
      assert.ok(verifyProxyAuth(SECRET, 10555, fwd.get(PROXY_AUTH_HEADER)), asset);
      // br/zstd must never be offered upstream: the Vercel rewrite hop
      // cannot decode those bodies and drops them (empty page in Chrome).
      assert.strictEqual(fwd.get("accept-encoding"), "gzip, identity", "upstream encoding pinned to gzip/identity");
    }
    // Control plane keeps its own assets; a not-yet-ACTIVE service keeps the
    // splash page's assets. Neither is rewritten upstream.
    for (const [host, status] of [
      ["www.syncbay.app", null],
      ["booting-prod.syncbay.app", "DEPLOYING"],
    ] as const) {
      if (status) registerServiceRoute(host, 10888, status, "http://127.0.0.1:10888", false);
      const res = await proxy(
        new NextRequest(`http://${host}/_next/static/css/app.css`, { headers: { host, accept: "text/css" } })
      );
      assert.strictEqual(res.headers.get("x-middleware-rewrite"), null, `${host} asset passes through`);
    }
  });

  await step("normalizeAcceptEncoding pins upstream to gzip/identity, honours q=0 refusals", async () => {
    const { normalizeAcceptEncoding, sanitizeForwardedHeaders } = await import("../src/lib/edge/forward-headers");
    assert.strictEqual(normalizeAcceptEncoding("gzip, deflate, br, zstd"), "gzip, identity");
    assert.strictEqual(normalizeAcceptEncoding("br, zstd"), "gzip, identity");
    assert.strictEqual(normalizeAcceptEncoding(undefined), "gzip, identity");
    assert.strictEqual(normalizeAcceptEncoding("gzip;q=0, br"), "identity");
    assert.strictEqual(normalizeAcceptEncoding("identity;q=0, *;q=0.5"), "gzip");
    const h = sanitizeForwardedHeaders(new Headers({ "accept-encoding": "gzip, br, zstd" }));
    assert.strictEqual(h.get("accept-encoding"), "gzip, identity");
  });

  await step("engine probe through a webhook runner is signed with the driver's secret", async () => {
    const { resolveProbeTargets } = await import("../src/lib/orchestrator/lifecycle");
    const driver = { type: "webhook", runnerUrl: "https://runner.example.test/", webhookSecret: "driver-secret" } as never;
    const t = resolveProbeTargets(driver, undefined, 10777, "/health");
    assert.strictEqual(t.primaryProbeUrl, "https://runner.example.test/health");
    assert.ok(verifyProxyAuth("driver-secret", 10777, t.probeHeaders?.[PROXY_AUTH_HEADER]));
    assert.strictEqual(t.probeHeaders?.["x-target-port"], "10777");
    const local = resolveProbeTargets({ type: "local" } as never, undefined, 10777, "/health");
    assert.strictEqual(local.probeHeaders, undefined);
  });

  console.log(`\n${passed} checks passed`);
}

run().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
