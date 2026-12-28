import crypto from "node:crypto";

/** sha256(secret) hex, first 16 chars — safe to store/display, never the secret. */
export function runnerKeyFingerprint(secret: string): string {
  return crypto.createHash("sha256").update(secret).digest("hex").slice(0, 16);
}

export function generateRunnerKey(): string {
  return `sbr_ak_${crypto.randomBytes(32).toString("base64url")}`;
}
