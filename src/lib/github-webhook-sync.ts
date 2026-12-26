import crypto from "crypto";
import { isSyncbayGithubHookUrl } from "./github-webhook-url";

/**
 * Pure planning for GitHub webhook registration, split out so the secret
 * re-sync behaviour is testable without Octokit/DB.
 *
 * Why always update an existing hook: GitHub's API never returns a hook's
 * secret, so secret drift is undetectable. A hook created before
 * GITHUB_WEBHOOK_SECRET was set (or before it was rotated) looks perfectly
 * healthy — right URL, events, active — yet every delivery fails signature
 * verification with 401. The only repair is to PATCH config.secret on every
 * ensure, which is idempotent and cheap.
 */

export const WEBHOOK_EVENTS = ["push", "pull_request"] as const;

export interface ExistingHook {
  id: number;
  active?: boolean;
  events?: string[];
  config?: { url?: string; content_type?: string };
}

export interface WebhookConfig {
  url: string;
  content_type: string;
  secret: string;
  insecure_ssl: string;
}

export type WebhookSyncPlan =
  | { action: "create"; events: string[]; config: WebhookConfig }
  | { action: "update"; hookId: number; events: string[]; config: WebhookConfig };

export function planWebhookSync(
  hooks: ExistingHook[],
  webhookUrl: string,
  secret: string
): WebhookSyncPlan {
  const events = [...WEBHOOK_EVENTS];
  const config: WebhookConfig = {
    url: webhookUrl,
    content_type: "json",
    secret,
    insecure_ssl: "0",
  };
  const ours = hooks.find((h) => isSyncbayGithubHookUrl(h.config?.url));
  if (!ours) return { action: "create", events, config };
  // Always update: re-syncs the (invisible) secret plus URL/events/active.
  return { action: "update", hookId: ours.id, events, config };
}


/** Verify GitHub's `x-hub-signature-256: sha256=<hex hmac>` over the raw body. */
export function verifyGithubSignature(rawBody: string, signature: string, secret: string): boolean {
  const digest = Buffer.from(
    "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex")
  );
  const provided = Buffer.from(signature);
  return provided.length === digest.length && crypto.timingSafeEqual(provided, digest);
}
