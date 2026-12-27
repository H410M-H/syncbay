/**
 * AES-256-GCM encryption for EnvironmentVariable.value and DatabaseInstance
 * connection URLs.
 *
 * Stored format: "v1:<iv_hex>:<tag_hex>:<ciphertext_hex>"
 * Legacy plaintext values (no "v1:" prefix) pass through maybeDecrypt() unchanged.
 *
 * Key source: VAR_ENCRYPTION_KEY env var (64 hex chars = 32 bytes).
 *
 * Fail-closed in production (F-05): encrypt() throws when the key is
 * missing or malformed instead of silently storing plaintext, and
 * decrypt() throws rather than injecting a "v1:..." ciphertext string into
 * an app when the key is missing/malformed or authentication fails.
 * Outside production (local dev without a key) encrypt() still returns
 * plaintext so development does not need the production key.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "v1:";
const KEY_HEX_RE = /^[0-9a-fA-F]{64}$/;

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

function getKey(): Buffer | null {
  const hex = process.env.VAR_ENCRYPTION_KEY?.trim();
  if (!hex || !KEY_HEX_RE.test(hex)) return null;
  return Buffer.from(hex, "hex");
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encrypt(plaintext: string): string {
  const key = getKey();
  if (!key) {
    if (isProduction()) {
      throw new Error(
        "VAR_ENCRYPTION_KEY is missing or malformed (expected 64 hex chars); refusing to store a secret in plaintext"
      );
    }
    return plaintext;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${ct.toString("hex")}`;
}

export function decrypt(stored: string): string {
  if (!stored.startsWith(PREFIX)) return stored;
  const key = getKey();
  if (!key) {
    if (isProduction()) {
      throw new Error(
        "VAR_ENCRYPTION_KEY is missing or malformed (expected 64 hex chars); cannot decrypt stored secret"
      );
    }
    return stored;
  }
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3) {
    if (isProduction()) throw new Error("Stored secret is malformed (expected v1:<iv>:<tag>:<ciphertext>)");
    return stored;
  }
  try {
    const [ivHex, tagHex, ctHex] = parts;
    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    const ct = Buffer.from(ctHex, "hex");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch (err) {
    if (isProduction()) {
      throw new Error("Failed to decrypt stored secret (wrong or rotated VAR_ENCRYPTION_KEY?)", { cause: err });
    }
    return stored;
  }
}

/** Decrypt if encrypted, return as-is otherwise (handles legacy plaintext rows). */
export function maybeDecrypt(value: string): string {
  return isEncrypted(value) ? decrypt(value) : value;
}
