import { spawnSync } from "node:child_process";

const previousSha = process.env.VERCEL_GIT_PREVIOUS_SHA;
if (!previousSha || !/^[0-9a-f]{7,40}$/i.test(previousSha)) process.exit(1);

const result = spawnSync("git", ["diff", "--name-only", previousSha, "HEAD"], {
  encoding: "utf8",
});
if (result.error || result.status !== 0) process.exit(1);

const files = result.stdout.trim().split("\n").filter(Boolean);
if (files.length === 0) process.exit(1);

const buildRelevant = files.some(
  (file) =>
    !file.endsWith(".md") &&
    !file.startsWith("docs/") &&
    !file.startsWith(".github/") &&
    !file.startsWith("infra/") &&
    !file.startsWith("deploy/") &&
    !file.startsWith("tests/")
);

process.exit(buildRelevant ? 1 : 0);
