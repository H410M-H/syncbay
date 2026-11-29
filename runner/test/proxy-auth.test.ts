/**
 * Proxied app traffic must be signed for its target port and reach only live app instances
 * (runner/src/proxy-auth.ts, `handleProxiedRequest` in runner/src/index.ts).
 * Real HTTP end to end: a real daemon, real app servers on the ports the pipeline assigned
 * (the build executor is MockPipelineExecutor, so the pipeline launches nothing itself).
 */

import assert from "node:assert";
import * as crypto from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { PortManager } from "../src/port-manager.ts";
import { BuildPipeline, MockPipelineExecutor } from "../src/pipeline.ts";
import { RunnerDaemon } from "../src/index.ts";
import { RunnerServices } from "../src/services.ts";
import {
  PROXY_AUTH_HEADER,
  PROXY_AUTH_TOLERANCE_SECONDS,
  parseTargetPort,
  resolveProxyAuthMode,
  signProxyAuth,
  verifyProxyAuth,
} from "../src/proxy-auth.ts";

const SECRET = "proxy-auth-test-key";

test("proxy auth: valid, expired, wrong port, wrong secret, malformed", () => {
  const now = Date.UTC(2026, 10, 29, 12, 0, 0);
  const token = signProxyAuth(SECRET, 12345, now);
  assert.match(token, /^v1\.\d+\.[a-f0-9]{64}$/);
  const ts = Math.floor(now / 1000);
  // Canonical string: "proxy.v1." + ts + "." + port
  const mac = crypto.createHmac("sha256", SECRET).update(`proxy.v1.${ts}.12345`).digest("hex");
  assert.strictEqual(token, `v1.${ts}.${mac}`);

  assert.strictEqual(verifyProxyAuth(SECRET, 12345, token, now), true);
  assert.strictEqual(verifyProxyAuth(SECRET, 12345, ` ${token} `, now), true, "surrounding whitespace");
  assert.strictEqual(verifyProxyAuth(SECRET, 12345, token.toUpperCase().replace("V1", "v1"), now), true, "hex case");
  // ±5 min window
  const tol = PROXY_AUTH_TOLERANCE_SECONDS * 1000;
  assert.strictEqual(verifyProxyAuth(SECRET, 12345, token, now + tol), true);
  assert.strictEqual(verifyProxyAuth(SECRET, 12345, token, now + tol + 1000), false, "expired");
  assert.strictEqual(verifyProxyAuth(SECRET, 12345, token, now - tol - 1000), false, "from the future");
  // Bound to the port and the secret
  assert.strictEqual(verifyProxyAuth(SECRET, 12346, token, now), false, "wrong port");
  assert.strictEqual(verifyProxyAuth("other-secret", 12345, token, now), false, "wrong secret");
  assert.strictEqual(verifyProxyAuth("", 12345, token, now), false, "no secret");

  const flipped = token.slice(0, -1) + (token.endsWith("0") ? "1" : "0");
  for (const bad of [
    undefined,
    null,
    42,
    ["a"],
    "",
    "v1",
    `v2.${ts}.${mac}`,
    `v1.${ts}`,
    `v1..${mac}`,
    `v1.${ts}.${mac.slice(0, 63)}`, // short MAC: rejected before timingSafeEqual (no length throw)
    `v1.${ts}.${mac}00`,
    `v1.${ts}.${"z".repeat(64)}`,
    `v1.-${ts}.${mac}`,
    `v1.${ts}.${mac}.extra`,
    flipped,
  ]) {
    assert.strictEqual(verifyProxyAuth(SECRET, 12345, bad, now), false, String(bad));
  }
  for (const port of [0, -1, 65536, 1.5, NaN]) assert.strictEqual(verifyProxyAuth(SECRET, port, token, now), false, String(port));
});

test("proxy auth: target port parsing and RUNNER_PROXY_AUTH mode", () => {
  assert.strictEqual(parseTargetPort("10001"), 10001);
  assert.strictEqual(parseTargetPort(["10002", "1"]), 10002);
  for (const bad of [undefined, "", "0", "65536", "12a", "1e3", "-5", " ", "123456"]) assert.strictEqual(parseTargetPort(bad), null, String(bad));
  assert.strictEqual(resolveProxyAuthMode(undefined), "required");
  assert.strictEqual(resolveProxyAuthMode("required"), "required");
  assert.strictEqual(resolveProxyAuthMode("OFF"), "off");
  assert.strictEqual(resolveProxyAuthMode("disabled"), "required", "unknown values fail closed");
});

interface Seen {
  headers: http.IncomingHttpHeaders;
  url: string;
}

async function listen(port: number, seen: Seen[]): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    seen.push({ headers: req.headers, url: req.url || "" });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ app: true, port }));
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  return server;
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
}

test("RunnerDaemon: proxied requests need a signature for a live app port; no implicit fallback", async () => {
  const pm = new PortManager({ rangeStart: 36200, rangeEnd: 36250 });
  const daemon = new RunnerDaemon({
    port: 0,
    host: "127.0.0.1",
    webhookSecret: SECRET,
    portManager: pm,
    pipeline: new BuildPipeline({ executor: new MockPipelineExecutor(), portManager: pm }),
    services: new RunnerServices({ portManager: pm, mode: "mock", dbHost: "127.0.0.1" }),
    proxyAuth: "required",
  });
  const daemonPort = await daemon.start();
  const base = `http://127.0.0.1:${daemonPort}`;
  const servers: http.Server[] = [];
  const appSeen: Seen[] = [];
  const otherSeen: Seen[] = [];
  const dbSeen: Seen[] = [];
  const signedHeaders = (port: number, secret = SECRET) => ({ "x-target-port": String(port), [PROXY_AUTH_HEADER]: signProxyAuth(secret, port) });

  try {
    const { job, done } = daemon.startJob({ jobId: "proxy_job_1", serviceName: "proxied" });
    await done;
    assert.strictEqual(job.status, "ACTIVE", job.error);
    const appPort = job.assignedPort!;
    servers.push(await listen(appPort, appSeen));

    // A local HTTP service the runner did not launch, and a managed database port with an HTTP listener.
    const otherPort = await freePort();
    servers.push(await listen(otherPort, otherSeen));
    const dbBody = JSON.stringify({ id: "proxydb1", provider: "POSTGRES" });
    const ts = Date.now().toString();
    const nonce = crypto.randomBytes(16).toString("hex");
    const sig = crypto.createHmac("sha256", SECRET).update(`${ts}.${nonce}.POST./api/databases.${dbBody}`).digest("hex");
    const created = await fetch(`${base}/api/databases`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Syncbay-Signature": `sha256=${sig}`, "X-Syncbay-Timestamp": ts, "X-Syncbay-Nonce": nonce },
      body: dbBody,
    });
    assert.strictEqual(created.status, 201);
    const dbPort = (await created.json()).port as number;
    assert.ok(pm.isPortAllocated(dbPort), "database port is reserved in the shared range");
    servers.push(await listen(dbPort, dbSeen));

    // Unsigned / wrongly signed → 401, the app is not touched
    const unsigned = await fetch(`${base}/`, { headers: { "x-target-port": String(appPort) } });
    assert.strictEqual(unsigned.status, 401);
    assert.strictEqual((await unsigned.json()).error, "unauthorized");
    const wrongSecret = await fetch(`${base}/`, { headers: signedHeaders(appPort, "not-the-secret") });
    assert.strictEqual(wrongSecret.status, 401);
    await wrongSecret.arrayBuffer();
    const otherPortsToken = await fetch(`${base}/`, { headers: { "x-target-port": String(appPort), [PROXY_AUTH_HEADER]: signProxyAuth(SECRET, otherPort) } });
    assert.strictEqual(otherPortsToken.status, 401, "a token for another port does not open this one");
    await otherPortsToken.arrayBuffer();
    const queryUnsigned = await fetch(`${base}/x?__sb_port=${appPort}`);
    assert.strictEqual(queryUnsigned.status, 401, "__sb_port unsigned");
    await queryUnsigned.arrayBuffer();
    const garbage = await fetch(`${base}/`, { headers: { "x-target-port": "abc" } });
    assert.strictEqual(garbage.status, 401);
    await garbage.arrayBuffer();
    // Even the daemon's own /health is not answered for an unsigned proxied request
    const health = await fetch(`${base}/health`, { headers: { "x-target-port": String(appPort) } });
    assert.strictEqual(health.status, 401);
    await health.arrayBuffer();
    assert.strictEqual(appSeen.length, 0, "app never saw an unauthenticated request");

    // Signed, but not a live app instance → 404 unknown_target, the port is not touched
    for (const port of [otherPort, dbPort, daemonPort, 36249]) {
      const r = await fetch(`${base}/`, { headers: signedHeaders(port) });
      assert.strictEqual(r.status, 404, `port ${port}`);
      assert.deepStrictEqual(await r.json(), { error: "unknown_target" });
      assert.strictEqual(r.headers.get("x-syncbay-proxy"), "unknown_target");
    }
    assert.strictEqual(otherSeen.length + dbSeen.length, 0, "unlaunched services and databases were not reached");

    // Signed for the app port → proxied; the app sees neither the token nor x-target-port
    const ok = await fetch(`${base}/hello?q=1`, { headers: { ...signedHeaders(appPort), "x-forwarded-host": "proxied-prod.syncbay.app" } });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(await ok.json(), { app: true, port: appPort });
    const viaQuery = await fetch(`${base}/q?__sb_port=${appPort}`, { headers: { [PROXY_AUTH_HEADER]: signProxyAuth(SECRET, appPort) } });
    assert.strictEqual(viaQuery.status, 200, "__sb_port works when signed");
    await viaQuery.arrayBuffer();
    assert.strictEqual(appSeen.length, 2);
    for (const s of appSeen) {
      assert.strictEqual(s.headers[PROXY_AUTH_HEADER], undefined, "auth header stripped");
      assert.strictEqual(s.headers["x-target-port"], undefined, "x-target-port stripped");
    }
    assert.strictEqual(appSeen[0].url, "/hello?q=1");
    assert.strictEqual(appSeen[0].headers["x-forwarded-host"], "proxied-prod.syncbay.app");

    // No x-target-port: never proxied, even with exactly one app port allocated
    const before = appSeen.length;
    const plain = await fetch(`${base}/some/app/path`);
    assert.strictEqual(plain.status, 404);
    assert.strictEqual((await plain.json()).error, "Route not found");
    const daemonHealth = await (await fetch(`${base}/health`)).json();
    assert.strictEqual(daemonHealth.status, "ok", "plain /health is the daemon's");
    assert.strictEqual(appSeen.length, before, "no implicit proxying to the only app");

    // A stopped instance is no longer a target
    await daemon.stopInstance(job.containerId!);
    const stopped = await fetch(`${base}/`, { headers: signedHeaders(appPort) });
    assert.strictEqual(stopped.status, 404);
    await stopped.arrayBuffer();
    assert.strictEqual(appSeen.length, before);
  } finally {
    for (const s of servers) await new Promise((r) => s.close(r));
    await daemon.stop();
  }
});

test("RunnerDaemon: a live app that does not answer still gets the restarting page / 502 after auth", async () => {
  const pm = new PortManager({ rangeStart: 36300, rangeEnd: 36350 });
  const daemon = new RunnerDaemon({
    port: 0,
    host: "127.0.0.1",
    webhookSecret: SECRET,
    portManager: pm,
    pipeline: new BuildPipeline({ executor: new MockPipelineExecutor(), portManager: pm }),
    proxyAuth: "required",
  });
  const base = `http://127.0.0.1:${await daemon.start()}`;
  try {
    const { job, done } = daemon.startJob({ jobId: "proxy_down_1", serviceName: "down" });
    await done;
    const headers = { "x-target-port": String(job.assignedPort), [PROXY_AUTH_HEADER]: signProxyAuth(SECRET, job.assignedPort!) };
    const page = await fetch(`${base}/`, { headers: { ...headers, accept: "text/html" } });
    assert.strictEqual(page.status, 503);
    assert.match(await page.text(), /This app is restarting/);
    const api = await fetch(`${base}/`, { headers });
    assert.strictEqual(api.status, 502);
    assert.strictEqual((await api.json()).error, "Bad Gateway");
  } finally {
    await daemon.stop();
  }
});

test("RunnerDaemon: RUNNER_PROXY_AUTH=off skips the token but still only reaches live apps", async () => {
  const pm = new PortManager({ rangeStart: 36400, rangeEnd: 36450 });
  const daemon = new RunnerDaemon({
    port: 0,
    host: "127.0.0.1",
    webhookSecret: SECRET,
    portManager: pm,
    pipeline: new BuildPipeline({ executor: new MockPipelineExecutor(), portManager: pm }),
    proxyAuth: "off",
  });
  const base = `http://127.0.0.1:${await daemon.start()}`;
  const seen: Seen[] = [];
  const servers: http.Server[] = [];
  try {
    const { job, done } = daemon.startJob({ jobId: "proxy_off_1", serviceName: "off" });
    await done;
    servers.push(await listen(job.assignedPort!, seen));
    const otherPort = await freePort();
    servers.push(await listen(otherPort, seen));
    const r = await fetch(`${base}/`, { headers: { "x-target-port": String(job.assignedPort) } });
    assert.strictEqual(r.status, 200);
    await r.arrayBuffer();
    const other = await fetch(`${base}/`, { headers: { "x-target-port": String(otherPort) } });
    assert.strictEqual(other.status, 404);
    await other.arrayBuffer();
    assert.strictEqual(seen.length, 1);
  } finally {
    for (const s of servers) await new Promise((r) => s.close(r));
    await daemon.stop();
  }
});

test("BuildPipeline: re-adopts running app containers after a daemon restart, never databases", async () => {
  const pm = new PortManager({ rangeStart: 36500, rangeEnd: 36550 });
  const exec = new MockPipelineExecutor();
  const full = (c: string) => c.repeat(64);
  exec.setHandler(/docker ps/, () => ({
    stdout: [
      `${full("a")}|syncbay-web-abcd1234-x1|build_1||0.0.0.0:36501->3000/tcp, :::36501->3000/tcp`,
      `${full("b")}|syncbay-legacy-ffff0000|||0.0.0.0:36502->8080/tcp`,
      `${full("c")}|syncbay-db-db1||db1|0.0.0.0:36503->5432/tcp`,
      `${full("d")}|unrelated|||0.0.0.0:36504->80/tcp`,
      `${full("e")}|syncbay-outside|||0.0.0.0:5999->80/tcp`,
      `${full("f")}|syncbay-noports|||`,
    ].join("\n"),
    stderr: "",
    exitCode: 0,
  }));
  const pipeline = new BuildPipeline({ executor: exec, portManager: pm });
  assert.strictEqual(await pipeline.adoptRunningContainers(), 2);
  assert.deepStrictEqual([36501, 36502, 36503, 36504, 5999].map((p) => pipeline.isLiveAppPort(p)), [true, true, false, false, false]);
  assert.ok(pm.isPortAllocated(36501) && pm.isPortAllocated(36502), "adopted ports are reserved");
  await pipeline.stopContainer(full("a"));
  assert.strictEqual(pipeline.isLiveAppPort(36501), false, "stop drops every alias of the port");
  assert.strictEqual(pm.isPortAllocated(36501), false);
});
