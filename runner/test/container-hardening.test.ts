import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { INSTANCE_TIERS } from "../src/tiers.ts";
import {
  containerHardeningFlags,
  databaseContainerCapArgs,
  imageRunsRootNginx,
  nativeExecutionAllowed,
} from "../src/container-hardening.ts";

// Defaults: caps + cap-drop + no-new-privileges, no forced user/read-only.
const defaults = containerHardeningFlags({} as NodeJS.ProcessEnv);
for (const flag of ["--memory=1g", "--memory-swap=1g", "--cpus=1", "--pids-limit=512", "--cap-drop=ALL", "--security-opt=no-new-privileges:true", "--sysctl=net.ipv4.ip_unprivileged_port_start=0"]) {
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
assert.ok(read("src/pipeline.ts").includes("containerHardeningFlags(process.env"), "app container hardening flags");
assert.ok(read("src/pipeline.ts").includes("nativeExecutionAllowed()"), "native gate wired");
const services = read("src/services.ts");
assert.ok(services.includes("127.0.0.1:${port}:5432") && services.includes("databaseContainerCapArgs()"), "db loopback + caps");

// Stock-nginx customer Dockerfiles: root entrypoint envsubst + worker setgid
// need minimal cap-adds; generated-template (USER nginx) and other images don't.
assert.equal(imageRunsRootNginx({ Entrypoint: ["/docker-entrypoint.sh"], Cmd: ["nginx", "-g", "daemon off;"] }), true);
assert.equal(imageRunsRootNginx({ User: "root", Cmd: ["nginx"] }), true);
assert.equal(imageRunsRootNginx({ User: "nginx", Entrypoint: [], Cmd: ["nginx", "-g", "daemon off; pid /tmp/nginx.pid;"] }), false, "generated template stays cap-dropped");
assert.equal(imageRunsRootNginx({ Cmd: ["node", "server.js"] }), false);
assert.equal(imageRunsRootNginx(null), false);
const nginxFlags = containerHardeningFlags({} as NodeJS.ProcessEnv, undefined, { nginxRootCaps: true });
for (const cap of ["SETGID", "SETUID", "CHOWN", "NET_BIND_SERVICE", "DAC_OVERRIDE", "FOWNER"]) {
  assert.ok(nginxFlags.includes(`--cap-add=${cap}`), `nginx caps include ${cap}`);
}
assert.ok(nginxFlags.includes("--cap-drop=ALL"), "cap-drop still applies before cap-add");
assert.ok(!defaults.includes("--cap-add="), "no cap-add by default");
assert.ok(read("src/pipeline.ts").includes("imageRunsRootNginx"), "pipeline detects stock nginx from image config");

console.log("container-hardening: all assertions passed");

// Tier enforcement: off/log/grandfathered are byte-identical to defaults;
// enforce applies tier caps clamped by operator ceiling and host RAM.
const tierOff = containerHardeningFlags({} as NodeJS.ProcessEnv, {
  instanceType: "lite",
  tierEnforcement: "off",
  tierGrandfathered: false,
});
assert.equal(tierOff, defaults, "flag off = byte-identical flags");
const logs: string[] = [];
const tierLog = containerHardeningFlags({} as NodeJS.ProcessEnv, {
  instanceType: "lite",
  tierEnforcement: "log",
  tierGrandfathered: false,
  onLog: (l) => logs.push(l),
});
assert.equal(tierLog, defaults, "log mode does not change flags");
assert.ok(logs.some((l) => l.includes("512m/0.25cpu")), "log mode reports would-be caps");
const grandfathered = containerHardeningFlags({} as NodeJS.ProcessEnv, {
  instanceType: "lite",
  tierEnforcement: "enforce",
  tierGrandfathered: true,
});
assert.equal(grandfathered, defaults, "grandfathered services keep 1g/1");
const enforced = containerHardeningFlags({} as NodeJS.ProcessEnv, {
  instanceType: "lite",
  tierEnforcement: "enforce",
  tierGrandfathered: false,
  hostMemoryMb: 1024,
});
assert.ok(enforced.includes("--memory=512m") && enforced.includes("--memory-swap=512m") && enforced.includes("--cpus=0.25"), "enforce applies lite caps");
const clampedFlags = containerHardeningFlags(
  { RUNNER_CONTAINER_MEMORY: "1g", RUNNER_CONTAINER_CPUS: "1" } as NodeJS.ProcessEnv,
  { instanceType: "standard-4", tierEnforcement: "enforce", tierGrandfathered: false, hostMemoryMb: 1024, onLog: (l) => logs.push(l) }
);
assert.ok(clampedFlags.includes("--memory=768m") && clampedFlags.includes("--cpus=1"), "host/operator ceilings clamp tier caps");
assert.ok(logs.some((l) => l.includes("clamped")), "clamp is logged");

// Tier table copies stay byte-identical across control plane and runner.
const controlTiers = readFileSync(new URL("../../src/lib/tiers.json", import.meta.url), "utf8");
const runnerTiers = readFileSync(new URL("../src/tiers.json", import.meta.url), "utf8");
assert.equal(runnerTiers, controlTiers, "tiers.json copies identical");
console.log("container-hardening tiers: all assertions passed");

assert.deepEqual(INSTANCE_TIERS, JSON.parse(runnerTiers), "embedded tier table matches tiers.json");
