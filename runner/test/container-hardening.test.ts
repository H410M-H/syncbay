import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  containerHardeningFlags,
  databaseContainerCapArgs,
  nativeExecutionAllowed,
} from "../src/container-hardening.ts";

// Defaults: caps + cap-drop + no-new-privileges, no forced user/read-only.
const defaults = containerHardeningFlags({} as NodeJS.ProcessEnv);
for (const flag of ["--memory=1g", "--memory-swap=1g", "--cpus=1", "--pids-limit=512", "--cap-drop=ALL", "--security-opt=no-new-privileges:true"]) {
  assert.ok(defaults.includes(flag), `default flags include ${flag}`);
}
assert.ok(!defaults.includes("--user="), "non-root is opt-in");
assert.ok(!defaults.includes("--read-only"), "read-only rootfs is opt-in");

// Operator tuning, validated against flag injection.
const tuned = containerHardeningFlags({
  RUNNER_CONTAINER_MEMORY: "512m",
  RUNNER_CONTAINER_CPUS: "0.5",
  RUNNER_CONTAINER_PIDS: "128",
  RUNNER_CONTAINER_USER: "1000:1000",
  RUNNER_CONTAINER_READONLY: "true",
} as NodeJS.ProcessEnv);
assert.ok(tuned.includes("--memory=512m") && tuned.includes("--cpus=0.5") && tuned.includes("--pids-limit=128"));
assert.ok(tuned.includes("--user=1000:1000") && tuned.includes("--read-only") && tuned.includes("--tmpfs=/tmp"));
const injected = containerHardeningFlags({
  RUNNER_CONTAINER_MEMORY: "1g --privileged",
  RUNNER_CONTAINER_USER: "root; rm -rf /",
} as NodeJS.ProcessEnv);
assert.ok(!injected.includes("--privileged") && injected.includes("--memory=1g"), "invalid memory falls back");
assert.ok(!injected.includes("--user="), "invalid user dropped");

// DB containers: caps only (entrypoints need root->gosu step-down).
const dbArgs = databaseContainerCapArgs({} as NodeJS.ProcessEnv);
assert.ok(dbArgs.includes("--memory=1g") && dbArgs.includes("--pids-limit=512"));
assert.ok(!dbArgs.some((a) => a.includes("cap-drop") || a.includes("no-new-privileges")));

// Native fallback: off in production unless explicitly allowed.
assert.equal(nativeExecutionAllowed({ NODE_ENV: "production" } as NodeJS.ProcessEnv), false);
assert.equal(nativeExecutionAllowed({ NODE_ENV: "production", RUNNER_ALLOW_NATIVE: "true" } as NodeJS.ProcessEnv), true);
assert.equal(nativeExecutionAllowed({ NODE_ENV: "development" } as NodeJS.ProcessEnv), true);
assert.equal(nativeExecutionAllowed({ NODE_ENV: "development", RUNNER_ALLOW_NATIVE: "false" } as NodeJS.ProcessEnv), false);

// Wiring: loopback publish everywhere a tenant/DB port is published.
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
assert.ok(read("src/pipeline.ts").includes("-p 127.0.0.1:{{PORT}}:"), "app container loopback publish");
assert.ok(read("src/pipeline.ts").includes("containerHardeningFlags()"), "app container hardening flags");
assert.ok(read("src/pipeline.ts").includes("nativeExecutionAllowed()"), "native gate wired");
const services = read("src/services.ts");
assert.ok(services.includes("127.0.0.1:${port}:5432") && services.includes("databaseContainerCapArgs()"), "db loopback + caps");

console.log("container-hardening: all assertions passed");
