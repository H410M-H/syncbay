/**
 * GitHub push-webhook URL proof: the registered hook must never point at the
 * redirecting apex host (GitHub does not follow redirects on delivery, which
 * silently disabled push auto-deploy — all deployments stayed MANUAL).
 */
import assert from "node:assert/strict";
import { githubWebhookUrl, isSyncbayGithubHookUrl } from "../src/lib/github-webhook-url";
import { planWebhookSync, verifyGithubSignature } from "../src/lib/github-webhook-sync";

assert.equal(githubWebhookUrl({} as NodeJS.ProcessEnv), "https://www.syncbay.app/api/webhooks/github");
assert.equal(
  githubWebhookUrl({ NEXT_PUBLIC_APP_URL: "https://syncbay.app" } as NodeJS.ProcessEnv),
  "https://www.syncbay.app/api/webhooks/github"
);
assert.equal(
  githubWebhookUrl({ NEXT_PUBLIC_APP_URL: "https://www.syncbay.app/" } as NodeJS.ProcessEnv),
  "https://www.syncbay.app/api/webhooks/github"
);
assert.equal(
  githubWebhookUrl({ NEXTAUTH_URL: "https://syncbay.app", NEXT_PUBLIC_APP_URL: "" } as NodeJS.ProcessEnv),
  "https://www.syncbay.app/api/webhooks/github"
);
assert.equal(
  githubWebhookUrl({ NEXT_PUBLIC_APP_URL: "http://localhost:3000" } as NodeJS.ProcessEnv),
  "http://localhost:3000/api/webhooks/github"
);
assert.equal(githubWebhookUrl({ NEXT_PUBLIC_APP_URL: "not a url" } as NodeJS.ProcessEnv), "https://www.syncbay.app/api/webhooks/github");

assert.equal(isSyncbayGithubHookUrl("https://syncbay.app/api/webhooks/github"), true);
assert.equal(isSyncbayGithubHookUrl("https://www.syncbay.app/api/webhooks/github"), true);
assert.equal(isSyncbayGithubHookUrl("https://www.syncbay.app/api/webhooks/stripe"), false);
assert.equal(isSyncbayGithubHookUrl("https://example.com/api/webhooks/github"), false);
assert.equal(isSyncbayGithubHookUrl(undefined), false);

// Secret re-sync: GitHub never returns a hook's secret, so a healthy-looking
// existing hook (right URL/events/active) must STILL be PATCHed with
// config.secret — otherwise a hook created before the env secret existed
// 401s every delivery forever.
const URL_OK = "https://www.syncbay.app/api/webhooks/github";
const healthy = [{ id: 42, active: true, events: ["push", "pull_request"], config: { url: URL_OK, content_type: "json" } }];
const planHealthy = planWebhookSync(healthy, URL_OK, "current-secret");
assert.equal(planHealthy.action, "update");
assert.equal(planHealthy.action === "update" && planHealthy.hookId, 42);
assert.equal(planHealthy.config.secret, "current-secret");
assert.equal(planHealthy.config.url, URL_OK);
assert.deepEqual(planHealthy.events, ["push", "pull_request"]);

// Drifted apex hook: updated to canonical www with secret.
const apex = [{ id: 7, active: false, events: ["push"], config: { url: "https://syncbay.app/api/webhooks/github" } }];
const planApex = planWebhookSync(apex, URL_OK, "s3cret");
assert.equal(planApex.action, "update");
assert.equal(planApex.config.url, URL_OK);
assert.equal(planApex.config.secret, "s3cret");

// No hook / only foreign hooks: create with secret.
assert.equal(planWebhookSync([], URL_OK, "x").action, "create");
const foreign = [{ id: 9, active: true, events: ["push"], config: { url: "https://example.com/hook" } }];
const planCreate = planWebhookSync(foreign, URL_OK, "x");
assert.equal(planCreate.action, "create");
assert.equal(planCreate.config.secret, "x");

// Receiver verification: sha256= prefix, raw body, wrong secret rejected.
import crypto from "node:crypto";
const body = JSON.stringify({ ref: "refs/heads/master", after: "ff915c5" });
const sig = "sha256=" + crypto.createHmac("sha256", "current-secret").update(body).digest("hex");
assert.equal(verifyGithubSignature(body, sig, "current-secret"), true);
assert.equal(verifyGithubSignature(body, sig, "stale-secret"), false);
assert.equal(verifyGithubSignature(body + " ", sig, "current-secret"), false);
assert.equal(verifyGithubSignature(body, sig.slice(7), "current-secret"), false);
assert.equal(verifyGithubSignature(body, "sha256=deadbeef", "current-secret"), false);

console.log("verify-github-webhook: all assertions passed");
