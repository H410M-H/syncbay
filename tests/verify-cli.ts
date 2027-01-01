import assert from "node:assert";
import * as fs from "node:fs";
import { parseCliArgs, CLI_VERSION } from "../src/cli/index";

const read = (p: string) => fs.readFileSync(p, "utf8");

// Version is single-sourced between CLI and package.json
assert.equal(CLI_VERSION, JSON.parse(read("package.json")).version);

// Arg parsing: new flags
let r = parseCliArgs(["deploy", "--service", "svc1", "--tarball", "app.tar.gz", "--commit", "abc1234", "--json"]);
assert.equal(r.command, "deploy");
assert.equal(r.options.service, "svc1");
assert.equal(r.options.tarball, "app.tar.gz");
assert.equal(r.options.commit, "abc1234");
assert.equal(r.options.json, true);

r = parseCliArgs(["env", "set", "KEY=value", "--service=svc1"]);
assert.equal(r.command, "env");
assert.deepEqual(r.extraArgs, ["set", "KEY=value"]);
assert.equal(r.options.service, "svc1");

r = parseCliArgs(["rollback", "dep1", "--instant"]);
assert.equal(r.command, "rollback");
assert.equal(r.options.instant, true);
assert.deepEqual(r.extraArgs, ["dep1"]);

r = parseCliArgs(["--version"]);
assert.equal(r.command, "version");

// Token API routes exist for every dashboard-parity command
for (const p of [
  "src/app/api/v1/services/[id]/env/route.ts",
  "src/app/api/v1/services/[id]/domains/route.ts",
  "src/app/api/v1/services/[id]/domains/[domainId]/verify/route.ts",
  "src/app/api/v1/services/[id]/tarball-upload/route.ts",
  "src/app/api/v1/deployments/rollback/route.ts",
]) assert.ok(fs.existsSync(p), `missing ${p}`);

// Env list never returns values; writes require FULL_ACCESS
const env = read("src/app/api/v1/services/[id]/env/route.ts");
assert.ok(!env.includes("v.value") && !env.includes("maybeDecrypt"), "env GET must not expose values");
assert.ok(env.includes('"FULL_ACCESS"'));

// Artefact retention: engine must not delete tarball after ACTIVE
const engine = read("src/lib/orchestrator/engine.ts");
assert.ok(!engine.includes("deleteTarballObject"), "tarball must be retained for rollback/redeploy");
assert.ok(engine.includes("artifact retained for rollback"));

console.log("verify-cli ok");
