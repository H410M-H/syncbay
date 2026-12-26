/**
 * Canonical GitHub webhook URL for push/PR auto-deploys.
 *
 * GitHub does NOT follow redirects when delivering webhooks. The apex
 * `syncbay.app` 308-redirects to `www.syncbay.app`, so a webhook registered
 * against the apex silently never delivers (every deployment stays MANUAL).
 * Always register the www host, whatever the configured app URL says.
 */
export function githubWebhookUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.NEXT_PUBLIC_APP_URL || env.NEXTAUTH_URL || "https://www.syncbay.app").trim();
  let base: string;
  try {
    const url = new URL(raw);
    if (url.hostname === "syncbay.app") url.hostname = "www.syncbay.app";
    url.pathname = "";
    url.search = "";
    url.hash = "";
    base = url.toString().replace(/\/$/, "");
  } catch {
    base = "https://www.syncbay.app";
  }
  return `${base}/api/webhooks/github`;
}

/** True when a GitHub hook config URL is one of ours (any syncbay host, webhook path). */
export function isSyncbayGithubHookUrl(value: string | undefined | null): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (
      (url.hostname === "syncbay.app" || url.hostname === "www.syncbay.app") &&
      url.pathname.replace(/\/$/, "") === "/api/webhooks/github"
    );
  } catch {
    return false;
  }
}
