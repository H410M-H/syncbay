/**
 * Newsletter subscription primitives (no database, no mailer).
 *
 * Subscribers are stored in the control-plane database; no email is sent by
 * the subscribe endpoint itself. The unsubscribe token is only ever stored
 * as a SHA-256 hash. The raw token is not returned to the browser: when a
 * future update email is sent, the sender generates a fresh token, stores
 * its hash, and embeds the raw token in that email's unsubscribe link.
 */

import { createHash, randomBytes } from "node:crypto";

export const NEWSLETTER_SOURCES = ["footer", "changelog"] as const;
export type NewsletterSource = (typeof NEWSLETTER_SOURCES)[number];

export function isNewsletterSource(value: unknown): value is NewsletterSource {
  return (
    typeof value === "string" &&
    (NEWSLETTER_SOURCES as readonly string[]).includes(value)
  );
}

/** Trim and lowercase; returns null when the address is not usable. */
export function normalizeNewsletterEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  // One "@", non-empty local part (<=64), dotted domain, no spaces/controls.
  if (/[\s<>()[\]\\,;:"\u0000-\u001f\u007f]/.test(email)) return null;
  const parts = email.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".")) {
    return null;
  }
  if (!domain || !domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) {
    return null;
  }
  const labels = domain.split(".");
  if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) {
    return null;
  }
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return null;
  return email;
}

export function generateUnsubscribeToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashUnsubscribeToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isPlausibleUnsubscribeToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
}

/**
 * Fixed-window-ish per-key limiter (sliding list of hit timestamps, same
 * shape as the abuse-intake limiter). In-memory per instance: a speed bump
 * against casual abuse, not a distributed quota.
 */
export function createRateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return function rateLimited(key: string, now = Date.now()): boolean {
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 10_000) hits.delete(hits.keys().next().value as string);
    return recent.length > limit;
  };
}
