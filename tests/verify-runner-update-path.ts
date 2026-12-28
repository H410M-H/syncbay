/**
 * Runner update-path truth: the live runner is the single EC2 host updated
 * manually over SSM (deploy/aws/ec2/deploy.sh). Dashboard banners must not
 * send operators to the not-live ECS task-definition rollout, and deploy.sh
 * must fail hard rather than silently building stale code.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let n = 0;
const ok = (name: string) => console.log(`ok ${++n} - ${name}`);

const dashboard = read("src/components/analytics/dashboard-analytics.tsx");
assert.ok(!dashboard.includes("through the ECS task definition"), "outdated banner must not point at ECS rollout");
assert.ok(!dashboard.includes("via the AWS ECS task definition"), "buildx banner must not point at ECS rollout");
assert.ok(!dashboard.includes("Check the ECS task deployment"), "update-failed banner must not blame ECS");
assert.ok(dashboard.includes("deploy/aws/ec2/deploy.sh"), "banners point at the EC2 manual update path");
ok("dashboard banners point at deploy/aws/ec2/deploy.sh, not the ECS README rollout");

const deploy = read("deploy/aws/ec2/deploy.sh");
assert.ok(!deploy.includes("git pull --ff-only || true"), "pull must fail hard");
assert.ok(deploy.includes("git pull --ff-only"), "fast-forward pull present");
assert.ok(deploy.includes("activeJobs"), "activeJobs precheck present");
assert.ok(deploy.includes("syncbay-runner:rollback"), "rollback tag present");
assert.ok(deploy.indexOf("syncbay-runner:rollback") < deploy.indexOf("build runner"), "rollback tagged before build");
ok("deploy.sh fails hard, checks activeJobs, tags rollback before building");

const claude = read("CLAUDE.md");
assert.ok(!claude.includes("the auto-updater pulls `main` within ~10 min"), "stale auto-updater claim removed");
ok("CLAUDE.md no longer claims a 10-minute auto-updater on the live kit");

console.log(`\n${n} checks passed`);
