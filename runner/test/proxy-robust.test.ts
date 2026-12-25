/**
 * Customer-traffic proxy robustness (runner/src/index.ts proxyRequest):
 * intermittent browser "page couldn't load" while curl succeeds came from
 * connection-level failures with no retry, a mid-body error handler that
 * threw after headers were sent, and keep-alive windows expiring in the
 * wrong order across Caddy → daemon → app.
 */

import assert from "node:assert";
import * as http from "node:http";
import test from "node:test";
import { PortManager } from "../src/port-manager.ts";
import { BuildPipeline, MockPipelineExecutor } from "../src/pipeline.ts";
import { normalizeAcceptEncoding, RunnerDaemon, stripHopByHopHeaders } from "../src/index.ts";
import { PROXY_AUTH_HEADER, signProxyAuth } from "../src/proxy-auth.ts";

const SECRET = "proxy-robust-test-key";

async function startDaemon(rangeStart: number) {
  const pm = new PortManager({ rangeStart, rangeEnd: rangeStart + 50 });
  const daemon = new RunnerDaemon({
    port: 0,
    host: "127.0.0.1",
    webhookSecret: SECRET,
    portManager: pm,
    pipeline: new BuildPipeline({ executor: new MockPipelineExecutor(), portManager: pm }),
    proxyAuth: "required",
  });
  const base = `http://127.0.0.1:${await daemon.start()}`;
  const { job, done } = daemon.startJob({ jobId: `robust_${rangeStart}`, serviceName: "robust" });
  await done;
  assert.strictEqual(job.status, "ACTIVE", job.error);
  const appPort = job.assignedPort!;
  const headers = { "x-target-port": String(appPort), [PROXY_AUTH_HEADER]: signProxyAuth(SECRET, appPort) };
  return { daemon, base, appPort, headers };
}

async function listenApp(port: number, handler: http.RequestListener): Promise<http.Server> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  return server;
}

test("stripHopByHopHeaders removes hop-by-hop and Connection-named headers", () => {
  const out = stripHopByHopHeaders({
    connection: "keep-alive, x-custom-hop",
    "keep-alive": "timeout=5",
    "transfer-encoding": "chunked",
    "x-custom-hop": "1",
    "content-type": "text/html",
    "x-forwarded-host": "app.syncbay.app",
  });
  assert.strictEqual(out["connection"], undefined);
  assert.strictEqual(out["keep-alive"], undefined);
  assert.strictEqual(out["transfer-encoding"], undefined);
  assert.strictEqual(out["x-custom-hop"], undefined);
  assert.strictEqual(out["content-type"], "text/html");
  assert.strictEqual(out["x-forwarded-host"], "app.syncbay.app");
});

test("proxy: idempotent GET retries a connection reset and succeeds", async () => {
  const { daemon, base, appPort, headers } = await startDaemon(36500);
  let hits = 0;
  const app = await listenApp(appPort, (req, res) => {
    hits++;
    if (hits === 1) {
      // Stale pooled socket / app restarting: reset before any response byte.
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("recovered");
  });
  try {
    const r = await fetch(`${base}/`, { headers });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(await r.text(), "recovered");
    assert.strictEqual(hits, 2, "exactly one replay");
  } finally {
    await new Promise((r) => app.close(r));
    await daemon.stop();
  }
});

test("proxy: non-idempotent POST is never replayed after a reset", async () => {
  const { daemon, base, appPort, headers } = await startDaemon(36600);
  let hits = 0;
  const app = await listenApp(appPort, (req) => {
    hits++;
    req.socket.destroy();
  });
  try {
    const r = await fetch(`${base}/submit`, { method: "POST", headers, body: "payload" });
    assert.strictEqual(r.status, 502);
    assert.strictEqual(r.headers.get("x-syncbay-proxy"), "upstream_error");
    assert.strictEqual(r.headers.get("cache-control"), "no-store");
    await r.arrayBuffer();
    assert.strictEqual(hits, 1, "POST reached the app once only");
  } finally {
    await new Promise((r) => app.close(r));
    await daemon.stop();
  }
});

test("proxy: mid-body upstream reset does not crash the daemon", async () => {
  const { daemon, base, appPort, headers } = await startDaemon(36700);
  let hits = 0;
  const app = await listenApp(appPort, (req, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(200, { "Content-Type": "text/html", "Content-Length": "100000" });
      res.write("<html>partial");
      setImmediate(() => req.socket.destroy());
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("still alive");
  });
  try {
    // The truncated response must fail fast, not hang and not kill the daemon
    // (the old error handler threw ERR_HTTP_HEADERS_SENT here).
    await assert.rejects(async () => {
      const r = await fetch(`${base}/`, { headers });
      await r.text();
    });
    const health = await fetch(`${base}/health`);
    assert.strictEqual(health.status, 200, "daemon survived the mid-body reset");
    await health.arrayBuffer();
    const again = await fetch(`${base}/`, { headers });
    assert.strictEqual(again.status, 200);
    assert.strictEqual(await again.text(), "still alive");
  } finally {
    await new Promise((r) => app.close(r));
    await daemon.stop();
  }
});

test("proxy: HEAD /health answers headers only; proxied OPTIONS reaches the app", async () => {
  const { daemon, base, appPort, headers } = await startDaemon(36800);
  const seen: string[] = [];
  const app = await listenApp(appPort, (req, res) => {
    seen.push(req.method || "");
    res.writeHead(200, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "https://example.com" });
    res.end("app");
  });
  try {
    const head = await fetch(`${base}/health`, { method: "HEAD" });
    assert.strictEqual(head.status, 200, "HEAD /health is not a 404");
    assert.strictEqual(await head.text(), "");

    const preflight = await fetch(`${base}/api/data`, {
      method: "OPTIONS",
      headers: { ...headers, Origin: "https://example.com", "Access-Control-Request-Method": "POST" },
    });
    assert.strictEqual(preflight.status, 200);
    assert.strictEqual(preflight.headers.get("access-control-allow-origin"), "https://example.com");
    await preflight.arrayBuffer();
    assert.deepStrictEqual(seen, ["OPTIONS"], "preflight reached the customer app, not the daemon");
  } finally {
    await new Promise((r) => app.close(r));
    await daemon.stop();
  }
});

test("normalizeAcceptEncoding pins upstream to gzip/identity, honours q=0 refusals", () => {
  assert.strictEqual(normalizeAcceptEncoding("gzip, deflate, br, zstd"), "gzip, identity");
  assert.strictEqual(normalizeAcceptEncoding("br, zstd"), "gzip, identity");
  assert.strictEqual(normalizeAcceptEncoding(undefined), "gzip, identity");
  assert.strictEqual(normalizeAcceptEncoding("gzip;q=0, br"), "identity");
  assert.strictEqual(normalizeAcceptEncoding("identity;q=0, *;q=0.5"), "gzip");
});

test("proxy: browser br/zstd Accept-Encoding never reaches the customer app", async () => {
  const { daemon, base, appPort, headers } = await startDaemon(36900);
  const seen: Array<string | undefined> = [];
  const app = await listenApp(appPort, (req, res) => {
    seen.push(req.headers["accept-encoding"]);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("app");
  });
  const get = (acceptEncoding: string) =>
    new Promise<number>((resolve, reject) => {
      const req = http.get(`${base}/`, { headers: { ...headers, "accept-encoding": acceptEncoding } }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode || 0));
      });
      req.on("error", reject);
    });
  try {
    // Chrome/Android advertises zstd+br; the Vercel rewrite hop in front of
    // the runner cannot decode those bodies and drops them (empty page).
    assert.strictEqual(await get("gzip, deflate, br, zstd"), 200);
    assert.strictEqual(await get("gzip;q=0, br"), 200);
    assert.deepStrictEqual(seen, ["gzip, identity", "identity"]);
  } finally {
    await new Promise((r) => app.close(r));
    await daemon.stop();
  }
});
