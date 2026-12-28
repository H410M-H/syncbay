/**
 * Syncbay Runner Agent — runner secret slots and dual-accept rotation.
 *
 * Exactly one secret is *current*: it is the only secret the runner signs or sends
 * outbound with (HMAC signing, `Authorization: Bearer …`, proxy-auth tokens).
 * During a rotation the operator may additionally configure:
 *
 *   RUNNER_SECRET_NEXT      the incoming secret, accepted for verification only
 *   RUNNER_SECRET_PREVIOUS  the outgoing secret, accepted for verification only
 *
 * Verification (canonical HMAC, bearer / `x-runner-secret`, proxy-auth) accepts
 * current, next and previous, so the control plane can switch its signing secret
 * before or after the runner's current secret is promoted without a window in
 * which signed requests fail. Next/previous are never used to sign or send.
 *
 * The current secret keeps its historical aliases and precedence:
 * `RUNNER_WEBHOOK_SECRET`, then `RUNNER_SECRET`, then `SYNCBAY_WEBHOOK_SECRET`.
 * Only the first non-empty alias is current; a stale lower-precedence alias is
 * not silently accepted as an extra secret.
 */

import * as crypto from "node:crypto";

export type RunnerSecretSlot = "current" | "next" | "previous";

export interface RunnerSecretEntry {
  slot: RunnerSecretSlot;
  secret: string;
}

/** Every environment variable that may carry a runner secret, in any slot. */
export const RUNNER_SECRET_ENV_NAMES = [
  "RUNNER_WEBHOOK_SECRET",
  "RUNNER_SECRET",
  "SYNCBAY_WEBHOOK_SECRET",
  "RUNNER_SECRET_NEXT",
  "RUNNER_SECRET_PREVIOUS",
] as const;

const RUNNER_SECRET_ENV_NAME_SET = new Set<string>(RUNNER_SECRET_ENV_NAMES);

/** True for a runner-secret variable name (case-insensitive: customer env is untrusted). */
export function isRunnerSecretEnvName(name: string): boolean {
  return RUNNER_SECRET_ENV_NAME_SET.has(name.toUpperCase());
}

/**
 * A copy of `env` with every runner-secret variable removed. Child processes
 * (builds, app processes/containers, shells, CLIs) must never inherit the
 * current, next or previous secret, and customer-supplied environment must not
 * be able to reintroduce one under a reserved name.
 */
export function stripRunnerSecretEnv<T extends Record<string, string | undefined>>(env: T): T {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!isRunnerSecretEnvName(key)) out[key] = value;
  }
  return out as T;
}

export interface ResolveRunnerSecretsOptions {
  /** Explicit current secret (daemon config); wins over the current aliases. */
  current?: string;
  /** Explicit next secret; `undefined` reads `RUNNER_SECRET_NEXT`, `""` disables it. */
  next?: string;
  /** Explicit previous secret; `undefined` reads `RUNNER_SECRET_PREVIOUS`, `""` disables it. */
  previous?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Resolves the accepted secret slots in priority order (current, next,
 * previous), dropping empty values and duplicates: when the same value is
 * configured in two slots (mid-rotation promotion), the earlier slot wins, so
 * a promoted secret reports as `current`, never as `next`.
 */
export function resolveRunnerSecrets(options: ResolveRunnerSecretsOptions = {}): RunnerSecretEntry[] {
  const env = options.env ?? process.env;
  const candidates: RunnerSecretEntry[] = [
    {
      slot: "current",
      secret: options.current || env.RUNNER_WEBHOOK_SECRET || env.RUNNER_SECRET || env.SYNCBAY_WEBHOOK_SECRET || "",
    },
    { slot: "next", secret: options.next !== undefined ? options.next : env.RUNNER_SECRET_NEXT || "" },
    { slot: "previous", secret: options.previous !== undefined ? options.previous : env.RUNNER_SECRET_PREVIOUS || "" },
  ];
  const seen = new Set<string>();
  return candidates.filter(({ secret }) => {
    if (!secret || seen.has(secret)) return false;
    seen.add(secret);
    return true;
  });
}

/**
 * Non-secret identifier for a secret: the first 16 hex chars of its SHA-256.
 * Safe to return/log so an operator can confirm which key a peer used without
 * either side revealing the secret itself.
 */
export function secretFingerprint(secret: string): string {
  return crypto.createHash("sha256").update(secret).digest("hex").slice(0, 16);
}

/** Timing-safe secret comparison that also hides length (both sides hashed first). */
export function timingSafeSecretEqual(candidate: string, secret: string): boolean {
  if (!candidate || !secret) return false;
  const a = crypto.createHash("sha256").update(candidate).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * The slot whose secret equals `candidate` (bearer / `x-runner-secret`
 * verification), or null. Every slot is compared, so timing does not reveal
 * which slot matched.
 */
export function matchRunnerSecret(
  entries: readonly RunnerSecretEntry[],
  candidate: string | undefined | null
): RunnerSecretEntry | null {
  if (!candidate) return null;
  let matched: RunnerSecretEntry | null = null;
  for (const entry of entries) {
    if (timingSafeSecretEqual(candidate, entry.secret) && !matched) matched = entry;
  }
  return matched;
}

/**
 * Bearer / `x-runner-secret` verification against every accepted slot.
 * `authorization` must be `Bearer <secret>` (scheme case-insensitive);
 * `xRunnerSecret` is the bare secret. When both headers are present both must
 * match the same slot, so a stray or stale header cannot widen acceptance.
 */
export function verifyRunnerSecretHeaders(
  entries: readonly RunnerSecretEntry[],
  headers: { authorization?: string | string[] | undefined; xRunnerSecret?: string | string[] | undefined }
): RunnerSecretEntry | null {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const authorization = first(headers.authorization);
  const xRunnerSecret = first(headers.xRunnerSecret);

  let bearer: string | undefined;
  if (authorization !== undefined) {
    const match = /^Bearer[ \t]+(.+)$/i.exec(authorization.trim());
    if (!match) return null;
    bearer = match[1].trim();
  }
  const headerSecret = xRunnerSecret?.trim() || undefined;
  if (!bearer && !headerSecret) return null;

  const bearerMatch = bearer ? matchRunnerSecret(entries, bearer) : null;
  const headerMatch = headerSecret ? matchRunnerSecret(entries, headerSecret) : null;
  if (bearer && !bearerMatch) return null;
  if (headerSecret && !headerMatch) return null;
  if (bearerMatch && headerMatch && bearerMatch.slot !== headerMatch.slot) return null;
  return bearerMatch ?? headerMatch;
}
