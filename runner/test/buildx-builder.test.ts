import { test } from "node:test";
import assert from "node:assert/strict";
import {
  builderCaps,
  builderCreateCommand,
  builderFingerprintFromInspect,
  builderName,
  buildkitdConfig,
  dockerBuildPrefix,
  ensureContainerBuilder,
  fallbackBuildCommand,
  hasRunningBuilderWorker,
  isBuildKitWorkerClosed,
  isCacheExportUnsupported,
  isContainerBuilder,
  recoverContainerBuilder,
} from "../src/buildx-builder.ts";

const GB = 1024 ** 3;
const BIG = { totalMemBytes: 16 * GB, cpus: 8 };
const MICRO = { totalMemBytes: 1 * GB, cpus: 2 };

function fakeExecutor(handler: (cmd: string) => { stdout: string; stderr: string; exitCode: number }) {
  const commands: string[] = [];
  return {
    commands,
    execute: async (cmd: string) => {
      commands.push(cmd);
      return handler(cmd);
    },
  };
}
const ok = (stdout = "") => ({ stdout, stderr: "", exitCode: 0 });
const RUNNING = "Driver: docker-container\nNodes:\nName: syncbay-builder0\nStatus: running\nBuildKit version: v0.16.0\n";
const fail = (stderr = "nope") => ({ stdout: "", stderr, exitCode: 1 });

test("builderName validates env override", () => {
  assert.equal(builderName({}), "syncbay-builder");
  assert.equal(builderName({ RUNNER_BUILDX_BUILDER: "my.builder-1" }), "my.builder-1");
  assert.equal(builderName({ RUNNER_BUILDX_BUILDER: "bad;rm -rf" }), "syncbay-builder");
});

test("isContainerBuilder detects driver", () => {
  assert.ok(isContainerBuilder("Name: syncbay-builder\nDriver: docker-container\n"));
  assert.ok(!isContainerBuilder("Driver: docker\n"));
});

test("ensure reuses existing container builder with running worker", async () => {
  const ex = fakeExecutor((cmd) =>
    cmd.includes("version") ? ok("github.com/docker/buildx v0.17.1") : ok(RUNNING)
  );
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}, BIG), "syncbay-builder");
  assert.deepEqual(ex.commands, [
    "docker buildx version",
    "docker buildx inspect syncbay-builder",
    "docker buildx inspect --bootstrap syncbay-builder",
  ]);
});

test("worker-closed detection and running-worker parsing", () => {
  assert.ok(isBuildKitWorkerClosed("ERROR: listing workers for Build: failed to list workers: is closed"));
  assert.ok(isBuildKitWorkerClosed("listing workers: connection is closed"));
  assert.ok(!isBuildKitWorkerClosed("npm ERR! build failed"));
  assert.ok(hasRunningBuilderWorker(RUNNING));
  assert.ok(!hasRunningBuilderWorker("Status: inactive"));
});

test("ensure recreates builder whose worker is closed, keeping state", async () => {
  let bootstraps = 0;
  const ex = fakeExecutor((cmd) => {
    if (cmd.includes("version")) return ok("github.com/docker/buildx v0.17.1");
    if (cmd.includes("--bootstrap")) return ++bootstraps === 1 ? fail("listing workers: is closed") : ok(RUNNING);
    if (cmd.includes("inspect")) return ok("Driver: docker-container");
    return ok("");
  });
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}, BIG), "syncbay-builder");
  assert.ok(ex.commands.includes("docker buildx rm --keep-state syncbay-builder"), ex.commands.join(" | "));
  assert.ok(ex.commands.some((c) => c.includes("create --name syncbay-builder")), ex.commands.join(" | "));
});

test("recover force-recreates builder keep-state", async () => {
  const ex = fakeExecutor((cmd) => {
    if (cmd.includes("version")) return ok("github.com/docker/buildx v0.17.1");
    if (cmd.includes("--bootstrap")) return ok(RUNNING);
    if (cmd.includes("inspect")) return ex.commands.some((c) => c.includes("create")) ? ok(RUNNING) : fail();
    return ok("");
  });
  assert.equal(await recoverContainerBuilder(ex, () => {}, {}, BIG), "syncbay-builder");
  assert.equal(ex.commands[0], "docker buildx rm --keep-state syncbay-builder");
});

test("ensure creates builder when missing", async () => {
  let inspected = 0;
  const ex = fakeExecutor((cmd) => {
    if (cmd.includes("version")) return ok("github.com/docker/buildx v0.17.1");
    if (cmd.includes("--bootstrap")) return ok(RUNNING);
    if (cmd.includes("inspect")) return ++inspected === 1 ? fail() : ok("Driver: docker-container");
    return ok("syncbay-builder");
  });
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}, BIG), "syncbay-builder");
  assert.ok(ex.commands.some((c) => c.includes("create --name syncbay-builder --driver docker-container")));
});

test("ensure falls back when create fails or disabled", async () => {
  const ex = fakeExecutor((cmd) => (cmd.includes("version") ? ok("github.com/docker/buildx v0.17.1") : fail()));
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}, BIG), null);
  assert.equal(await ensureContainerBuilder(ex, () => {}, { RUNNER_BUILDX_CONTAINER_BUILDER: "false" }, BIG), null);
});

test("prefix, fallback command and cache-export detection", () => {
  assert.equal(dockerBuildPrefix("syncbay-builder"), "docker buildx build --builder syncbay-builder --load");
  assert.equal(dockerBuildPrefix(null), "docker build");
  const cache = " --cache-from type=local,src=/c --cache-to type=local,dest=/c,mode=min";
  assert.equal(
    fallbackBuildCommand(`docker buildx build --builder syncbay-builder --load -t img${cache} /src`, cache),
    "docker build -t img /src"
  );
  assert.ok(isCacheExportUnsupported("ERROR: Cache export is not supported for the docker driver"));
});

test("builderCaps defaults cap a micro builder and leave CPU headroom", () => {
  const caps = builderCaps({}, MICRO);
  assert.equal(caps.enabled, true);
  assert.equal(caps.memoryMb, 512);
  assert.equal(caps.memorySwapMb, 1024);
  assert.equal(caps.cpuLimit, 1.5);
  assert.equal(caps.cpuQuota, 150000);
  assert.equal(caps.cpuPeriod, 100000);
  assert.equal(caps.maxParallelism, 1);
  assert.match(caps.fingerprint, /^[0-9a-f]{16}$/);
  // Single CPU keeps 0.2 headroom; big hosts are uncapped unless forced.
  assert.equal(builderCaps({}, { totalMemBytes: 1 * GB, cpus: 1 }).cpuLimit, 0.8);
  assert.equal(builderCaps({}, BIG).enabled, false);
  assert.equal(builderCaps({ RUNNER_BUILDX_CAPS: "true" }, BIG).enabled, true);
  assert.equal(builderCaps({ RUNNER_BUILDX_CAPS: "false" }, MICRO).enabled, false);
  // 2 GiB hosts get a builder ceiling that fits buildkitd + a large npm ci.
  const twoGb = builderCaps({}, { totalMemBytes: 2 * GB, cpus: 2 });
  assert.equal(twoGb.memoryMb, 1536);
  assert.equal(twoGb.memorySwapMb, 3072);
});

test("builderCaps validates env overrides", () => {
  const caps = builderCaps(
    { RUNNER_BUILDX_MEMORY_MB: "512", RUNNER_BUILDX_MEMORY_SWAP_MB: "256", RUNNER_BUILDX_CPU_LIMIT: "99", RUNNER_BUILDX_MAX_PARALLELISM: "0" },
    MICRO
  );
  assert.equal(caps.memoryMb, 512);
  assert.equal(caps.memorySwapMb, 512, "memory-swap is raised to at least memory");
  assert.equal(caps.cpuLimit, 2, "cpu limit clamps to host CPUs");
  assert.equal(caps.maxParallelism, 1);
  const junk = builderCaps({ RUNNER_BUILDX_MEMORY_MB: "lots;rm" }, MICRO);
  assert.equal(junk.memoryMb, 512);
  assert.notEqual(junk.fingerprint, caps.fingerprint);
});

test("create command and buildkitd config carry the caps", () => {
  const caps = builderCaps({}, MICRO);
  const cmd = builderCreateCommand("syncbay-builder", caps, "/tmp/syncbay-buildkitd-syncbay-builder.toml");
  assert.match(cmd, /--driver-opt network=host/);
  assert.match(cmd, /--driver-opt memory=512m/);
  assert.match(cmd, /--driver-opt memory-swap=1024m/);
  assert.match(cmd, /--driver-opt cpu-quota=150000/);
  assert.match(cmd, /--driver-opt cpu-period=100000/);
  assert.match(cmd, new RegExp(`--driver-opt env\\.SYNCBAY_BUILDER_CAPS=${caps.fingerprint}`));
  assert.match(cmd, /--buildkitd-config '\/tmp\/syncbay-buildkitd-syncbay-builder\.toml'/);
  assert.match(buildkitdConfig(caps), /\[worker\.oci\]\n  max-parallelism = 1/);
  assert.equal(builderCreateCommand("b", builderCaps({}, BIG)), "docker buildx create --name b --driver docker-container --driver-opt network=host");
});

test("fingerprint is read back from inspect driver options", () => {
  const caps = builderCaps({}, MICRO);
  const inspect = `Name: syncbay-builder\nDriver: docker-container\nDriver Options: network="host" memory="512m" env.SYNCBAY_BUILDER_CAPS="${caps.fingerprint}"\nStatus: inactive\n`;
  assert.equal(builderFingerprintFromInspect(inspect), caps.fingerprint);
  assert.equal(builderFingerprintFromInspect("Driver Options: network=\"host\""), null);
});

test("ensure recreates a drifted builder keeping state, then reuses the capped one", async () => {
  const caps = builderCaps({}, MICRO);
  let phase = 0;
  const ex = fakeExecutor((cmd) => {
    if (cmd.includes("version")) return ok("github.com/docker/buildx v0.17.1");
    if (cmd.includes("--bootstrap")) return ok(`Driver: docker-container\nDriver Options: env.SYNCBAY_BUILDER_CAPS="${caps.fingerprint}"\nStatus: running`);
    if (cmd.includes("inspect")) {
      phase += 1;
      return phase === 1
        ? ok('Driver: docker-container\nDriver Options: network="host"')
        : ok(`Driver: docker-container\nDriver Options: env.SYNCBAY_BUILDER_CAPS="${caps.fingerprint}"`);
    }
    return ok("");
  });
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}, MICRO), "syncbay-builder");
  assert.ok(ex.commands.some((c) => c === "docker buildx rm --keep-state syncbay-builder"), ex.commands.join(" | "));
  assert.ok(ex.commands.some((c) => c.includes("create") && c.includes("memory=512m") && c.includes("--buildkitd-config")), ex.commands.join(" | "));
  // Second ensure sees the matching fingerprint and does not recreate.
  const before = ex.commands.length;
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}, MICRO), "syncbay-builder");
  assert.deepEqual(ex.commands.slice(before), [
    "docker buildx version",
    "docker buildx inspect syncbay-builder",
    "docker buildx inspect --bootstrap syncbay-builder",
  ]);
});

test("ensure retries uncapped when capped creation is rejected, without churn", async () => {
  const ex = fakeExecutor((cmd) => {
    if (cmd.includes("version")) return ok("github.com/docker/buildx v0.17.1");
    if (cmd.includes("--bootstrap")) return ok(RUNNING);
    if (cmd.includes("inspect")) return ex.commands.some((c) => c.includes("create") && !c.includes("memory=")) ? ok("Driver: docker-container") : fail();
    if (cmd.includes("memory=")) return fail("invalid driver option");
    return ok("");
  });
  const env = { RUNNER_BUILDX_BUILDER: "caps-rejected-builder" };
  assert.equal(await ensureContainerBuilder(ex, () => {}, env, MICRO), "caps-rejected-builder");
  assert.ok(ex.commands.some((c) => c.includes("create") && !c.includes("memory=")), ex.commands.join(" | "));
});
