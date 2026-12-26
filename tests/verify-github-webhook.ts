/**
 * GitHub push-webhook URL proof: the registered hook must never point at the
 * redirecting apex host (GitHub does not follow redirects on delivery, which
 * silently disabled push auto-deploy — all deployments stayed MANUAL).
 */
import assert from "node:assert/strict";
import { githubWebhookUrl, isSyncbayGithubHookUrl } from "../src/lib/github-webhook-url";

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

console.log("verify-github-webhook: all assertions passed");
