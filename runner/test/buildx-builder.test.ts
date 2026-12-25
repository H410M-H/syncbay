import { test } from "node:test";
import assert from "node:assert/strict";
import {
  builderName,
  dockerBuildPrefix,
  ensureContainerBuilder,
  fallbackBuildCommand,
  isCacheExportUnsupported,
  isContainerBuilder,
} from "../src/buildx-builder.ts";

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

test("ensure reuses existing container builder", async () => {
  const ex = fakeExecutor(() => ok("Driver: docker-container"));
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}), "syncbay-builder");
  assert.deepEqual(ex.commands, ["docker buildx inspect syncbay-builder"]);
});

test("ensure creates builder when missing", async () => {
  let inspected = 0;
  const ex = fakeExecutor((cmd) => {
    if (cmd.includes("inspect")) return ++inspected === 1 ? fail() : ok("Driver: docker-container");
    return ok("syncbay-builder");
  });
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}), "syncbay-builder");
  assert.ok(ex.commands.some((c) => c.includes("create --name syncbay-builder --driver docker-container")));
});

test("ensure falls back when create fails or disabled", async () => {
  const ex = fakeExecutor((cmd) => (cmd.includes("create") ? fail() : fail()));
  assert.equal(await ensureContainerBuilder(ex, () => {}, {}), null);
  assert.equal(await ensureContainerBuilder(ex, () => {}, { RUNNER_BUILDX_CONTAINER_BUILDER: "false" }), null);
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
