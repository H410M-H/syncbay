/**
 * Instant build flow: BuildKit cache mounts, memory-aware concurrency/heap caps, and artifact
 * reuse (same commit redeploys skip the build entirely).
 */

import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { PortManager } from "../src/port-manager.ts";
import { BuildPipeline, MockPipelineExecutor, buildMemoryMb, defaultConcurrentBuilds } from "../src/pipeline.ts";
import { detectStack, generateDockerfile, type StackFiles } from "../src/stacks/index.ts";

const GB = 1024 ** 3;

test("concurrency and heap cap scale with host memory (micro = 1 build, capped heap)", () => {
  assert.strictEqual(defaultConcurrentBuilds(1 * GB), 1);
  assert.strictEqual(defaultConcurrentBuilds(2 * GB), 1);
  assert.strictEqual(defaultConcurrentBuilds(8 * GB), 2);
  assert.strictEqual(buildMemoryMb(1 * GB, {}), 512);
  assert.strictEqual(buildMemoryMb(2 * GB, {}), 1536);
  assert.strictEqual(buildMemoryMb(8 * GB, {}), 0);
  // Micro heap is validated into 384-512: overrides tune inside the window, never uncap.
  assert.strictEqual(buildMemoryMb(1 * GB, { RUNNER_BUILD_MEMORY_MB: "0" }), 512);
  assert.strictEqual(buildMemoryMb(1 * GB, { RUNNER_BUILD_MEMORY_MB: "2560" }), 512);
  assert.strictEqual(buildMemoryMb(1 * GB, { RUNNER_BUILD_MEMORY_MB: "128" }), 384);
  assert.strictEqual(buildMemoryMb(1 * GB, { RUNNER_BUILD_MEMORY_MB: "448" }), 448);
  assert.strictEqual(buildMemoryMb(1 * GB, { RUNNER_BUILD_MEMORY_MB: "junk" }), 512);
  assert.strictEqual(buildMemoryMb(8 * GB, { RUNNER_BUILD_MEMORY_MB: "512" }), 512);
  assert.strictEqual(buildMemoryMb(8 * GB, { RUNNER_BUILD_MEMORY_MB: "0" }), 0);
  assert.strictEqual(buildMemoryMb(2 * GB, { RUNNER_BUILD_MEMORY_MB: "99999" }), 1536, "override clamps to 75% of RAM");
});

function mem(files: Record<string, string>): StackFiles {
  const keys = Object.keys(files);
  return {
    exists: (rel) => rel in files || keys.some((k) => k.startsWith(`${rel}/`)),
    read: (rel) => (rel in files ? files[rel] : null),
    list: (rel) => [...new Set(keys.filter((k) => k.startsWith(`${rel}/`)).map((k) => k.slice(rel.length + 1).split("/")[0]))],
  };
}

test("generated Dockerfiles carry per-service cache mounts and the heap cap", () => {
  const stack = detectStack(
    mem({
      "package.json": JSON.stringify({ name: "app", scripts: { build: "next build", start: "next start" }, dependencies: { next: "15" } }),
      "package-lock.json": "{}",
    })
  )!;
  const df = generateDockerfile(stack, { port: 3000, cacheKey: "svc123", buildMemoryMb: 512 });
  assert.match(df, /--mount=type=cache,id=syncbay-svc123-npm,target=\/root\/\.npm,sharing=locked/);
  assert.match(df, /--mount=type=cache,id=syncbay-svc123-next-cache,target=\/app\/\.next\/cache,sharing=locked/);
  assert.match(df, /npm ci --include=dev --prefer-offline/);
  // Runner heap cap wins: app NODE_OPTIONS heap sizes are stripped, cap is last.
  assert.match(df, /sed -E 's\/--max-old-space-size/);
  assert.match(df, /--max-old-space-size=512\\"/);
  assert.ok(!df.includes("--max-old-space-size=512 $NODE_OPTIONS"), "cap must not precede app NODE_OPTIONS");
  // A literal heap override in the build command is rewritten to the cap, other flags kept.
  const overridden = generateDockerfile(stack, {
    port: 3000,
    buildMemoryMb: 512,
    buildCommand: "NODE_OPTIONS='--max-old-space-size=2560 --trace-warnings' next build",
  });
  assert.ok(!overridden.includes("2560"), "app heap override must not survive");
  assert.match(overridden, /--max-old-space-size=512 --trace-warnings/);
  assert.match(df, /sed -i -E 's\/--max-old-space-size.*package\.json/);
  // A different service gets a different cache namespace (no cross-tenant cache sharing).
  const other = generateDockerfile(stack, { port: 3000, cacheKey: "svc999" });
  assert.ok(!other.includes("syncbay-svc123-"));
});

test("micro Dockerfiles cap threads and heap on install, build and prune", () => {
  const stack = detectStack(
    mem({
      "package.json": JSON.stringify({ name: "app", scripts: { build: "next build", start: "next start" }, dependencies: { next: "15" } }),
      "package-lock.json": "{}",
    })
  )!;
  const df = generateDockerfile(stack, { port: 3000, cacheKey: "svc123", buildMemoryMb: 512, buildCpus: 8 });
  // Install and prune run capped even though the host reports 8 CPUs.
  assert.match(df, /UV_THREADPOOL_SIZE=2 RAYON_NUM_THREADS=2; export NODE_OPTIONS=.*--max-old-space-size=512.*npm ci/);
  assert.match(df, /UV_THREADPOOL_SIZE=2 RAYON_NUM_THREADS=2; export NODE_OPTIONS=.*--max-old-space-size=512.*npm prune/);
  // Build step pins both pools to 2 instead of scaling with CPUs.
  assert.match(df, /NODE_ENV=production FORCE_COLOR=0 UV_THREADPOOL_SIZE=2 RAYON_NUM_THREADS=2/);
  assert.ok(!df.includes("UV_THREADPOOL_SIZE=8"));
  // A stale 640 cap is validated down to the micro window.
  const stale = generateDockerfile(stack, { port: 3000, buildMemoryMb: 640 });
  assert.ok(!stale.includes("--max-old-space-size=640"));
  assert.match(stale, /--max-old-space-size=512/);
  // Uncapped hosts keep plain install/prune steps.
  const big = generateDockerfile(stack, { port: 3000, buildCpus: 8 });
  assert.ok(!big.includes("RAYON_NUM_THREADS"));
  assert.match(big, /UV_THREADPOOL_SIZE=8/);
});

test("artifact reuse: same-commit redeploy retags the existing image and skips docker build", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "syncbay-buildflow-"));
  fs.writeFileSync(path.join(dir, "requirements.txt"), "fastapi\n");
  fs.writeFileSync(path.join(dir, "main.py"), "from fastapi import FastAPI\napp = FastAPI()\n");
  const exec = new MockPipelineExecutor();
  for (const f of ["requirements.txt", "main.py"]) exec.mockedFiles.add(path.join(dir, f));
  // The commit image already exists on this runner.
  exec.setHandler(/docker image inspect .*sha-abcdef123456/, () => ({ stdout: "[{}]", stderr: "", exitCode: 0 }));
  const logs: string[] = [];
  const result = await new BuildPipeline({
    executor: exec,
    portManager: new PortManager({ rangeStart: 39100, rangeEnd: 39119 }),
  }).execute({
    jobId: "buildflowjob1",
    serviceId: "svc123",
    serviceName: "web",
    commitSha: "abcdef1234567890",
    workDir: dir,
    onLog: (l) => logs.push(l),
  } as any);
  assert.strictEqual(result.success, true, result.error);
  assert.ok(!exec.commands.some((c) => (c.startsWith("docker build -t") || c.startsWith("docker buildx build"))), `no build ran: ${exec.commands.join(" | ")}`);
  assert.ok(exec.commands.some((c) => c.includes("docker tag syncbay-web:sha-abcdef123456")));
  assert.match(logs.join("\n"), /Reusing existing image .* skipping build/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("clean rebuild never reuses the artifact", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "syncbay-buildflow-"));
  fs.writeFileSync(path.join(dir, "requirements.txt"), "fastapi\n");
  fs.writeFileSync(path.join(dir, "main.py"), "from fastapi import FastAPI\napp = FastAPI()\n");
  const exec = new MockPipelineExecutor();
  for (const f of ["requirements.txt", "main.py"]) exec.mockedFiles.add(path.join(dir, f));
  exec.setHandler(/docker image inspect/, () => ({ stdout: "[{}]", stderr: "", exitCode: 0 }));
  const result = await new BuildPipeline({
    executor: exec,
    portManager: new PortManager({ rangeStart: 39120, rangeEnd: 39139 }),
  }).execute({
    jobId: "buildflowjob2",
    serviceId: "svc123",
    serviceName: "web",
    commitSha: "abcdef1234567890",
    cleanBuild: true,
    workDir: dir,
  } as any);
  assert.strictEqual(result.success, true, result.error);
  const build = exec.commands.find((c) => (c.startsWith("docker build -t") || c.startsWith("docker buildx build")))!;
  assert.ok(build.includes("--no-cache"), build);
  assert.ok(!build.includes("type=local"), "clean rebuild bypasses the local layer cache");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("node server images are multi-stage with dev deps pruned; standalone ships the traced bundle", async () => {
  const { buildxCacheArgs } = await import("../src/pipeline.ts");
  const next = detectStack(
    mem({
      "package.json": JSON.stringify({ scripts: { build: "next build", start: "next start" }, dependencies: { next: "16" } }),
      "package-lock.json": "{}",
    })
  )!;
  // Bare `next build` on Next >= 15 is upgraded to Turbopack; custom scripts are untouched.
  assert.strictEqual(next.buildCommand, "npx next build --turbopack");
  const df = generateDockerfile(next, { port: 3000, cacheKey: "svc", buildCpus: 2 });
  assert.match(df, /FROM node:22-bookworm-slim AS build/);
  assert.match(df, /npm prune --omit=dev/);
  assert.match(df, /COPY --from=build \/app \/app/);
  assert.match(df, /NODE_ENV=production FORCE_COLOR=0 UV_THREADPOOL_SIZE=4/);

  const standalone = detectStack(
    mem({
      "package.json": JSON.stringify({ scripts: { build: "next build", start: "next start" }, dependencies: { next: "16" } }),
      "next.config.ts": "export default { output: 'standalone' };",
    })
  )!;
  const sdf = generateDockerfile(standalone, { port: 3000 });
  assert.match(sdf, /COPY --from=build \/app\/\.next\/standalone \.\//);
  assert.match(sdf, /COPY --from=build \/app\/\.next\/static \.\/\.next\/static/);
  assert.match(sdf, /node server\.js/);
  assert.ok(!sdf.includes("npm prune"));

  // A start command that needs a dev tool keeps dev dependencies.
  const tsx = detectStack(
    mem({ "package.json": JSON.stringify({ scripts: { build: "tsc", start: "tsx src/index.ts" }, dependencies: { express: "4" } }) })
  )!;
  assert.ok(!generateDockerfile(tsx, { port: 3000 }).includes("npm prune"));

  // Remote S3 cache: per-service prefix; clean rebuilds export but do not import.
  const s3 = { RUNNER_BUILDX_CACHE_S3_BUCKET: "syncbay-artifacts", RUNNER_BUILDX_CACHE_S3_REGION: "us-east-1" };
  assert.match(buildxCacheArgs("svc1", false, s3).args, /--cache-from type=s3,bucket=syncbay-artifacts,region=us-east-1,prefix=syncbay\/buildcache\/svc1\/ --cache-to type=s3.*mode=min/);
  const clean = buildxCacheArgs("svc1", true, s3).args;
  assert.ok(!clean.includes("--cache-from") && clean.includes("--cache-to type=s3"));
  // Unsafe bucket values fall back to the local cache instead of reaching the shell.
  assert.match(buildxCacheArgs("svc1", false, { RUNNER_BUILDX_CACHE_S3_BUCKET: "x;rm -rf /" }, "/cache/svc1").args, /type=local/);
  const localClean = buildxCacheArgs("svc1", true, {}, "/cache/svc1").args;
  assert.ok(!localClean.includes("--cache-from") && localClean.includes("--cache-to type=local"));
});

test("static nginx template runs non-root so cap-drop=ALL cannot kill it at startup", () => {
  const stack = detectStack(mem({ "index.html": "<h1>hi</h1>" }))!;
  const df = generateDockerfile(stack, { port: 8080, cacheKey: "svc123" });
  // Root nginx master + --cap-drop=ALL = setgid(101) EPERM exit; run as nginx user.
  assert.match(df, /^USER nginx$/m);
  assert.match(df, /chown -R nginx:nginx \/etc\/nginx\/conf\.d/);
  assert.match(df, /pid \/tmp\/nginx\.pid/);
  // Listen port is baked in at build time: no envsubst template and no stock
  // entrypoint scripts to fail as the non-root nginx user under cap-drop=ALL.
  assert.match(df, /listen 8080;/);
  assert.ok(!df.includes("envsubst") && !df.includes("/etc/nginx/templates"), "no envsubst template rendering");
  assert.match(df, /^ENTRYPOINT \[\]$/m);
});

test("micro npm install heap is capped below the build heap so npm ci fits beside buildkitd", () => {
  const stack = detectStack(
    mem({
      "package.json": JSON.stringify({ name: "app", scripts: { build: "next build", start: "next start" }, dependencies: { next: "15" } }),
      "package-lock.json": "{}",
    })
  )!;
  const df = generateDockerfile(stack, { port: 3000, cacheKey: "svc123", buildMemoryMb: 512 });
  const installLine = df.split("\n").find((l) => l.includes("npm ci"))!;
  assert.match(installLine, /--max-old-space-size=384/);
  assert.match(installLine, /npm_config_maxsockets=4/);
  // The framework build step keeps the full validated micro heap.
  assert.match(df, /--max-old-space-size=512/);
});
