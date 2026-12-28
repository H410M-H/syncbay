import { createHash, timingSafeEqual } from "node:crypto";
import { readRunnerSecrets } from "@/lib/orchestrator/runner-secret";

/**
 * Checks `Authorization: Bearer <secret>` / `x-runner-secret` against the runner
 * secret slots (current, RUNNER_SECRET_NEXT, RUNNER_SECRET_PREVIOUS during a
 * staged rotation). Returns false when no secret is configured; callers decide
 * whether an unset secret is acceptable. Hash-compare so length never leaks.
 */
export function hasValidRunnerSecret(headers: Headers): boolean {
  const secrets = readRunnerSecrets();
  if (secrets.length === 0) return false;
  const raw = headers.get("authorization") || headers.get("x-runner-secret");
  if (!raw) return false;
  const token = raw.startsWith("Bearer ") ? raw.slice(7) : raw;
  const provided = createHash("sha256").update(token).digest();
  return secrets.some(({ secret }) =>
    timingSafeEqual(provided, createHash("sha256").update(secret).digest())
  );
}
