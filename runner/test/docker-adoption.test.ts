/**
 * Container re-adoption after a runner restart, against a REAL Docker daemon (skipped when
 * `docker info` fails or the base image is not cached). This is what keeps production apps
 * answering through `RUNNER_URL` after the auto-updater restarts the runner:
 *
 *   1.7.0   an app deployed by BuildPipeline (labelled `syncbay.app-job`) is re-adopted by a fresh
 *           daemon and a signed proxied request reaches it
 *   legacy  a container started the way runner 1.6.x did (`syncbay-<service>-<job>-<tag>`, no
 *           label) is re-adopted too
 *   db      a managed-database container (`syncbay-db-*`, `syncbay.managed-db` label) is never
 *           adopted, even when it answers HTTP
 *
 * Run: cd runner && npm run test:docker   (ports 46100-46199; base image via E2E_ADOPT_IMAGE,
 * default node:22-alpine). Every container and image created here is removed afterwards.
 */

import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { PortManager } from "../src/port-manager.ts";
import { BuildPipeline, DefaultPipelineExecutor } from "../src/pipeline.ts";
import { RunnerServices } from "../src/services.ts";
import { RunnerDaemon } from "../src/index.ts";
import { PROXY_AUTH_HEADER, signProxyAuth } from "../src/proxy-auth.ts";

const BASE_IMAGE = process.env.E2E_ADOPT_IMAGE || "node:22-alpine";
const docker = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" });
const dockerOk = docker("info", "--format", "{{.ServerVersion}}").status === 0 && docker("image", "inspect", BASE_IMAGE).status === 0;
const skip = dockerOk ? false : `Docker or the ${BASE_IMAGE} image is not available`;

const SECRET = "docker-adoption-secret";
const run = Date.now().toString(36).slice(-6);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sb-docker-adopt-"));
const LEGACY_PORT = 46150;
const DB_PORT = 46160;
const containers: string[] = [];
const images: string[] = [];

process.env.RUNNER_AUTO_INSTALL_BUILDX = "false";

test.after(() => {
  for (const name of containers) docker("rm", "-f", name);
  for (const id of docker("ps", "-aq", "--filter", `name=syncbay-adopt${run}`).stdout.split("\n").filter(Boolean)) docker("rm", "-f", id);
  for (const image of images) docker("rmi", "-f", image);
  fs.rmSync(root, { recursive: true, force: true });
});

test("re-adoption: 1.7.0 and legacy app containers answer through a restarted daemon; databases never", { skip, timeout: 240_000 }, async () => {
  // App: answers every path with its name, on $PORT.
  const dir = path.join(root, "app");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "server.js"),
    `require("http").createServer((q, s) => s.end(JSON.stringify({ app: process.env.APP_NAME || "new", url: q.url, auth: q.headers["${PROXY_AUTH_HEADER}"] || null }))).listen(Number(process.env.PORT || 3000), "0.0.0.0");`
  );
  fs.writeFileSync(path.join(dir, "Dockerfile"), `FROM ${BASE_IMAGE}\nWORKDIR /app\nCOPY server.js .\nCMD ["node", "server.js"]\n`);

  // 1. Deploy through the real pipeline (first daemon process).
  const pm1 = new PortManager({ rangeStart: 46100, rangeEnd: 46140 });
  const pipeline1 = new BuildPipeline({ executor: new DefaultPipelineExecutor(), portManager: pm1 });
  const logs: string[] = [];
  const result = await pipeline1.execute({
    jobId: `adopt${run}job`,
    deploymentId: `dep${run}`,
    serviceId: `svc-adopt-${run}`,
    serviceName: `adopt${run}`,
    workDir: dir,
    targetPort: 3000,
    onLog: (l) => logs.push(l),
  });
  if (result.containerId) containers.push(result.containerId);
  images.push(`syncbay-adopt${run}:${`adopt${run}job`.slice(0, 8)}`);
  assert.strictEqual(result.success, true, `${result.error}\n${logs.slice(-20).join("\n")}`);
  const appPort = result.assignedPort!;
  assert.ok(appPort >= 46100 && appPort <= 46140, `port ${appPort}`);
  const label = docker("inspect", "-f", '{{index .Config.Labels "syncbay.app-job"}}', result.containerId!).stdout.trim();
  assert.strictEqual(label, `adopt${run}job`, "new app containers carry the syncbay.app-job label");

  // 3. A container started the way runner 1.6.x did: syncbay-<service>-<job[0:8]>-<tag>, no label.
  const imageTag = images[0];
  const legacyName = `syncbay-adopt${run}-legacy00-old${run}`;
  const legacy = docker("run", "-d", "--name", legacyName, "--restart", "unless-stopped", "-p", `${LEGACY_PORT}:3000`, "-e", "PORT=3000", "-e", "APP_NAME=legacy", imageTag);
  assert.strictEqual(legacy.status, 0, legacy.stderr);
  containers.push(legacyName);

  // 4. A managed database container (same labels/name scheme as runner/src/services.ts) that even answers HTTP.
  const dbName = `syncbay-db-adopt${run}`;
  const dbc = docker("run", "-d", "--name", dbName, "--label", `syncbay.managed-db=adopt${run}`, "--restart", "unless-stopped", "-p", `${DB_PORT}:3000`, "-e", "APP_NAME=db", imageTag);
  assert.strictEqual(dbc.status, 0, dbc.stderr);
  containers.push(dbName);

  // Wait until both answer directly (so a 404 below is the daemon's choice, not a dead container).
  for (const port of [LEGACY_PORT, DB_PORT]) {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const ok = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false);
      if (ok) break;
      if (Date.now() > deadline) throw new Error(`container on ${port} did not answer`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  // 2. "Restart": a fresh daemon with a fresh pipeline and port manager (no in-memory state).
  const pm2 = new PortManager({ rangeStart: 46100, rangeEnd: 46199 });
  const daemon = new RunnerDaemon({
    port: 0,
    host: "127.0.0.1",
    webhookSecret: SECRET,
    portManager: pm2,
    pipeline: new BuildPipeline({ executor: new DefaultPipelineExecutor(), portManager: pm2 }),
    services: new RunnerServices({ portManager: pm2, mode: "mock" }),
    proxyAuth: "required",
  });
  const base = `http://127.0.0.1:${await daemon.start()}`;
  try {
    const via = (port: number, p = "/") => fetch(`${base}${p}`, { headers: { "x-target-port": String(port), [PROXY_AUTH_HEADER]: signProxyAuth(SECRET, port) } });

    // The first proxied request waits for the adoption scan, so no sleep is needed.
    const fresh = await via(appPort, "/after-restart");
    assert.strictEqual(fresh.status, 200, "1.7.0 container re-adopted");
    assert.deepStrictEqual(await fresh.json(), { app: "new", url: "/after-restart", auth: null }, "token stripped before the app");

    const old = await via(LEGACY_PORT);
    assert.strictEqual(old.status, 200, "pre-1.7.0 container re-adopted");
    assert.strictEqual((await old.json()).app, "legacy");

    const db = await via(DB_PORT);
    assert.strictEqual(db.status, 404, "managed database never adopted");
    assert.deepStrictEqual(await db.json(), { error: "unknown_target" });

    const unsigned = await fetch(`${base}/`, { headers: { "x-target-port": String(appPort) } });
    assert.strictEqual(unsigned.status, 401);
    await unsigned.arrayBuffer();

    assert.ok(pm2.isPortAllocated(appPort) && pm2.isPortAllocated(LEGACY_PORT), "adopted ports are reserved against re-allocation");
    assert.strictEqual(pm2.isPortAllocated(DB_PORT), false);

    // Stopping an adopted container (by its full id, as the control plane does) ends proxying.
    const fullId = docker("inspect", "-f", "{{.Id}}", legacyName).stdout.trim();
    await daemon.stopInstance(fullId);
    const gone = await via(LEGACY_PORT);
    assert.strictEqual(gone.status, 404, "stopped adopted container is no longer a target");
    await gone.arrayBuffer();
    assert.notStrictEqual(docker("inspect", "-f", "{{.State.Running}}", legacyName).stdout.trim(), "true");
  } finally {
    await daemon.stop();
  }
});
