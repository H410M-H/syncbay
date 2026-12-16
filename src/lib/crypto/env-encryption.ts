/**
 * AES-256-GCM encryption for EnvironmentVariable.value and DatabaseInstance connection URLs.
 *
 * Stored format: "v1:<iv_hex>:<tag_hex>:<ciphertext_hex>"
 * Legacy plaintext values (no "v1:" prefix) pass through maybeDecrypt() unchanged.
 *
 * Key source: VAR_ENCRYPTION_KEY env var (64 hex chars = 32 bytes).
 * Without the key, encrypt() returns plaintext and maybeDecrypt() returns plaintext —
 * allowing a gradual rollout and local dev without the key.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "v1:";
const KEY_HEX_LEN = 64;

function getKey(): Buffer | null {
  const hex = process.env.VAR_ENCRYPTION_KEY?.trim();
  if (!hex || hex.length !== KEY_HEX_LEN) return null;
  try {
    return Buffer.from(hex, "hex");
  } catch {
    return null;
  }
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encrypt(plaintext: string): string {
  const key = getKey();
  if (!key) return plaintext;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${ct.toString("hex")}`;
}

export function decrypt(stored: string): string {
  if (!stored.startsWith(PREFIX)) return stored;
  const key = getKey();
  if (!key) return stored;
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3) return stored;
  try {
    const [ivHex, tagHex, ctHex] = parts;
    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    const ct = Buffer.from(ctHex, "hex");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    return stored;
  }
}

/** Decrypt if encrypted, return as-is otherwise (handles legacy plaintext rows). */
export function maybeDecrypt(value: string): string {
  return isEncrypted(value) ? decrypt(value) : value;
}
