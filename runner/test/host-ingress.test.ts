/**
 * Direct host ingress (runner/src/host-ingress.ts + RunnerDaemon branch):
 * tenant Host → exact table route → live app port, bypassing the Vercel edge.
 * Unknown/reserved hosts never reach an app or the daemon API; visitor
 * routing/forwarding headers and platform cookies are stripped; snapshot
 * push is HMAC-signed, version-monotonic and shape-validated; the Caddy
 * on-demand TLS ask endpoint answers only on loopback for ACTIVE routes.
 */

import assert from "node:assert";
import * as crypto from "node:crypto";
import * as http from "node:http";
import test from "node:test";
import { PortManager } from "../src/port-manager.ts";
import { BuildPipeline, MockPipelineExecutor } from "../src/pipeline.ts";
import { RunnerDaemon } from "../src/index.ts";
import { RunnerServices } from "../src/services.ts";
import {
  HostIngressTable,
  IngressRateLimiter,
  isTenantIngressHost,
  parseIngressSnapshot,
  tenantUpstreamPathname,
  tlsAskAllowed,
} from "../src/host-ingress.ts";

const SECRET = "host-ingress-test-key";

test("host classification: tenant vs reserved/control-plane/multi-label", () => {
  for (const host of ["web-production.syncbay.app", "executivemochi.pk", "www.executivemochi.pk", "app.example.com"]) {
    assert.strictEqual(isTenantIngressHost(host), true, host);
  }
  for (const host of [
    "syncbay.app", "www.syncbay.app", "runner.syncbay.app", "api.syncbay.app", "cname.syncbay.app",
    "ingress.syncbay.app", "a.b.syncbay.app", "localhost", "x.localhost", "127.0.0.1", "[::1]", "", "bad_host!.com",
  ]) {
    assert.strictEqual(isTenantIngressHost(host), false, host);
  }
});

test("snapshot parsing rejects bad shapes, reserved hosts, duplicates", () => {
  const good = { version: 2, generatedAt: 1000, routes: [{ hostname: "Web-Production.Syncbay.App.", port: 10001 }] };
  const parsed = parseIngressSnapshot(good);
  assert.strictEqual(parsed?.routes[0].hostname, "web-production.syncbay.app");
  assert.strictEqual(parsed?.routes[0].status, "ACTIVE");
  for (const bad of [
    null, {}, { version: -1, generatedAt: 1, routes: [] },
    { version: 1, generatedAt: 1, routes: [{ hostname: "runner.syncbay.app", port: 10001 }] },
    { version: 1, generatedAt: 1, routes: [{ hostname: "a.example.com", port: 0 }] },
    { version: 1, generatedAt: 1, routes: [{ hostname: "a.example.com", port: 10001 }, { hostname: "a.example.com", port: 10002 }] },
    { version: 1, generatedAt: 1, routes: [{ hostname: "a.example.com", port: 10001, ports: [10001, "x"] }] },
  ]) {
    assert.strictEqual(parseIngressSnapshot(bad), null, JSON.stringify(bad));
  }
});

test("table: snapshot monotonic, local merge, tls ask, rate limiter, cdn-cgi collapse", () => {
  const table = new HostIngressTable();
  table.setLocal({ hostname: "local.syncbay.app", port: 10001, status: "ACTIVE" });
  assert.strictEqual(tlsAskAllowed("local.syncbay.app", table), true);
  assert.strictEqual(tlsAskAllowed("runner.syncbay.app", table), false);
  assert.strictEqual(tlsAskAllowed("unknown.example.com", table), false);
  const snap = parseIngressSnapshot({ version: 10, generatedAt: 2000, routes: [{ hostname: "shop.example.com", port: 10002, status: "SLEEPING" }] })!;
  assert.strictEqual(table.applySnapshot(snap), true);
  assert.strictEqual(table.get("local.syncbay.app"), undefined, "snapshot is authoritative");
  assert.strictEqual(tlsAskAllowed("shop.example.com", table), false, "non-ACTIVE gets no cert");
  assert.strictEqual(table.applySnapshot(snap), false, "replay/stale rejected");
  const restored = HostIngressTable.fromJSON(JSON.parse(JSON.stringify(table.toJSON())));
  assert.strictEqual(restored?.snapshotVersion, 10);
  assert.strictEqual(restored?.get("shop.example.com")?.port, 10002);

  const limiter = new IngressRateLimiter(2);
  assert.strictEqual(limiter.allow("h|1.2.3.4", 60_000), true);
  assert.strictEqual(limiter.allow("h|1.2.3.4", 60_001), true);
  assert.strictEqual(limiter.allow("h|1.2.3.4", 60_002), false);
  assert.strictEqual(limiter.allow("h|1.2.3.4", 120_000), true, "next window");

  assert.strictEqual(tenantUpstreamPathname("/cdn-cgi/image/width=800/api/images/a.webp"), "/api/images/a.webp");
  assert.strictEqual(tenantUpstreamPathname("/cdn-cgi/image/w=1/https://old.example/x.webp"), "/x.webp");
  assert.strictEqual(tenantUpstreamPathname("/shop"), "/shop");
});

interface Seen { headers: http.IncomingHttpHeaders; url: string; method: string }

function rawRequest(port: number, host: string, path: string, headers: Record<string, string> = {}, method = "GET", body?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { Host: host, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c as Buffer));
      res.on("end", () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function signedHeaders(pathname: string, body: string, secret = SECRET): Record<string, string> {
  const ts = Date.now().toString();
  const nonce = crypto.randomBytes(16).toString("hex");
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.${nonce}.POST.${pathname}.${body}`).digest("hex");
  return { "Content-Type": "application/json", "X-Syncbay-Signature": `sha256=${sig}`, "X-Syncbay-Timestamp": ts, "X-Syncbay-Nonce": nonce };
}

test("RunnerDaemon direct ingress: routes tenant host, strips spoofed headers/cookies, gates daemon API", async () => {
  const pm = new PortManager({ rangeStart: 36300, rangeEnd: 36350 });
  const daemon = new RunnerDaemon({
    port: 0,
    host: "127.0.0.1",
    webhookSecret: SECRET,
    portManager: pm,
    pipeline: new BuildPipeline({ executor: new MockPipelineExecutor(), portManager: pm }),
    services: new RunnerServices({ portManager: pm, mode: "mock", dbHost: "127.0.0.1" }),
    proxyAuth: "required",
    hostIngress: "on",
    ingressRatePerMinute: 1000,
  });
  const daemonPort = await daemon.start();
  const seen: Seen[] = [];
  let app: http.Server | null = null;
  try {
    const { job, done } = daemon.startJob({
      jobId: "ingress_job_1",
      serviceName: "shop",
      domains: [{ hostname: "shop-production.syncbay.app" }, { hostname: "shop.example.com" }],
    });
    await done;
    assert.strictEqual(job.status, "ACTIVE", job.error);
    const appPort = job.assignedPort!;
    app = http.createServer((req, res) => {
      seen.push({ headers: req.headers, url: req.url || "", method: req.method || "" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ app: true }));
    });
    await new Promise<void>((r) => app!.listen(appPort, "127.0.0.1", () => r()));

    // Local deploy routes are in the table without any control-plane push.
    assert.ok(daemon.getHostIngressRoutes().some((r) => r.hostname === "shop.example.com" && r.port === appPort));

    // Tenant host proxies; spoofed routing/forwarding + platform cookie stripped.
    const ok = await rawRequest(daemonPort, "shop.example.com", "/products?__sb_port=9999", {
      "x-syncbay-proxy-auth": "garbage",
      "x-forwarded-for": "6.6.6.6, 203.0.113.9",
      "cf-connecting-ip": "6.6.6.6",
      cookie: "__Secure-next-auth.session-token=secret; cart=abc",
    });
    assert.strictEqual(ok.status, 200, ok.body);
    const appSeen = seen.at(-1)!;
    assert.strictEqual(appSeen.url, "/products", "__sb_port stripped");
    assert.strictEqual(appSeen.headers["x-syncbay-proxy-auth"], undefined);
    assert.strictEqual(appSeen.headers["cf-connecting-ip"], undefined);
    assert.strictEqual(appSeen.headers["x-forwarded-host"], "shop.example.com");
    assert.strictEqual(appSeen.headers["x-forwarded-for"], "203.0.113.9", "only Caddy-appended hop trusted");
    assert.strictEqual(appSeen.headers["x-real-ip"], "203.0.113.9");
    assert.strictEqual(appSeen.headers.cookie, "cart=abc", "platform session cookie stripped, tenant cookie kept");
    assert.strictEqual(ok.headers["access-control-allow-origin"], undefined, "daemon CORS not imposed on tenant");

    // Unknown host: 404, app untouched. Tenant /health goes to the app, not the daemon.
    const before = seen.length;
    const unknown = await rawRequest(daemonPort, "nope.example.com", "/");
    assert.strictEqual(unknown.status, 404);
    assert.strictEqual(JSON.parse(unknown.body).error, "unknown_host");
    assert.strictEqual(seen.length, before);
    const tenantHealth = await rawRequest(daemonPort, "shop.example.com", "/health");
    assert.strictEqual(tenantHealth.status, 200);
    assert.strictEqual(seen.at(-1)!.url, "/health");

    // Platform-only path on tenant host: 503, never the daemon/control plane.
    const wake = await rawRequest(daemonPort, "shop.example.com", "/api/v1/services/wake", {}, "POST", "{}");
    assert.strictEqual(wake.status, 503);

    // TLS ask: loopback Host only, ACTIVE route only.
    const ask = await rawRequest(daemonPort, "127.0.0.1", "/internal/tls-ask?domain=shop.example.com");
    assert.strictEqual(ask.status, 200);
    const askUnknown = await rawRequest(daemonPort, "127.0.0.1", "/internal/tls-ask?domain=evil.example.com");
    assert.strictEqual(askUnknown.status, 403);
    const askViaTenant = await rawRequest(daemonPort, "shop.example.com", "/internal/tls-ask?domain=shop.example.com");
    assert.strictEqual(seen.at(-1)!.url, "/internal/tls-ask?domain=shop.example.com", "tenant-host ask path proxies to app");
    assert.strictEqual(askViaTenant.status, 200);

    // Snapshot push: unsigned 401, signed applies, stale replay 409.
    const snapshot = JSON.stringify({
      version: Date.now(),
      generatedAt: Date.now(),
      routes: [{ hostname: "alias.example.com", port: appPort, status: "ACTIVE" }],
    });
    const unsigned = await rawRequest(daemonPort, "runner.syncbay.app", "/api/ingress/routes", { "Content-Type": "application/json" }, "POST", snapshot);
    assert.strictEqual(unsigned.status, 401);
    const pushed = await rawRequest(daemonPort, "runner.syncbay.app", "/api/ingress/routes", signedHeaders("/api/ingress/routes", snapshot), "POST", snapshot);
    assert.strictEqual(pushed.status, 200, pushed.body);
    const alias = await rawRequest(daemonPort, "alias.example.com", "/");
    assert.strictEqual(alias.status, 200);
    const replay = await rawRequest(daemonPort, "runner.syncbay.app", "/api/ingress/routes", signedHeaders("/api/ingress/routes", snapshot), "POST", snapshot);
    assert.strictEqual(replay.status, 409, "stale snapshot version rejected");
  } finally {
    if (app) await new Promise((r) => app!.close(r));
    await daemon.stop();
  }
});
