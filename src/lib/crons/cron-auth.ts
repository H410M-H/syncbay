import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Authorizes scheduled platform jobs with `Authorization: Bearer <CRON_SECRET>`,
 * compared in constant time.
 * No header is trusted on its own and there is no default secret. Only outside
 * production, with CRON_SECRET unset, is an unauthenticated call allowed (local dev).
 */
export function isAuthorizedCronRequest(headers: Headers): boolean {
  const secrets = [process.env.CRON_SECRET, process.env.RUNNER_SECRET, process.env.RUNNER_SECRET_NEXT, process.env.RUNNER_SECRET_PREVIOUS].filter(Boolean) as string[];
  if (secrets.length === 0) return process.env.NODE_ENV !== "production";
  const header = headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return false;
  // Hash both sides so lengths match and nothing leaks through timing.
  // RUNNER_SECRET is accepted too: the runner daemon is the per-minute cron caller
  // (it is already trusted to build/run customer code), so no second secret has to
  // be distributed to the runner host for recovery to run.
  const provided = createHash("sha256").update(header.slice(7)).digest();
  return secrets.some((secret) => timingSafeEqual(provided, createHash("sha256").update(secret).digest()));
}
