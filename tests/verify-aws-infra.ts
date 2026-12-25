import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bin = readFileSync("infra/bin/syncbay.ts", "utf8");
const stack = readFileSync("infra/lib/free-tier-stack.ts", "utf8");
const doc = readFileSync("docs/operations/aws-implementation.md", "utf8");

// Default CDK app is free-tier only; paid legacy stacks are opt-in.
assert.match(bin, /new FreeTierStack\(app, 'SyncbayFreeTier'/);
assert.match(bin, /legacyPaidStacks.*=== 'true'/);
assert.doesNotMatch(bin, /654574824569/);

// Free foundation covers storage, queue, registry, cron, alarms, OIDC.
for (const token of [
  "s3.Bucket", "sqs.Queue", "ecr.Repository", "lambda.Function",
  "events.Rule", "cloudwatch.Alarm", "sns.Topic",
  "iam.OpenIdConnectProvider", "syncbay-github-cdk-diff",
  "syncbay-github-runner-image", "syncbay-github-deploy",
]) assert.ok(stack.includes(token), `missing ${token}`);

// No paid resource types in the default stack, no committed secrets.
for (const paid of [
  "aws-ecs", "aws-elasticloadbalancingv2", "aws-globalaccelerator",
  "aws-elasticache", "aws-rds", "aws-wafv2", "aws-codebuild",
]) assert.ok(!stack.includes(paid), `paid module leaked into free stack: ${paid}`);
assert.doesNotMatch(stack, /AKIA[0-9A-Z]{16}|BEGIN (RSA|OPENSSH) PRIVATE KEY/);

// Runbook classifies paid services and keeps the approval gate explicit.
for (const token of ["Free tier", "Paid", "explicit cost approval", "SKIP_DB_MIGRATE", "OIDC"]) {
  assert.ok(doc.includes(token), `runbook missing ${token}`);
}
console.log("AWS infra checks passed (free-tier default, paid stacks gated, OIDC roles, runbook).");
