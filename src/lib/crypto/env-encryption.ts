/**
 * AES-256-GCM encryption for EnvironmentVariable.value and DatabaseInstance
 * connection URLs.
 *
 * Stored formats:
 *   v1: "v1:<iv_hex>:<tag_hex>:<ciphertext_hex>" (current writes)
 *   v2: "v2:<keyId>:<aad_b64url>:<iv_hex>:<tag_hex>:<ciphertext_hex>"
 *       (key-rotation format; dual-read only until explicitly enabled)
 * Legacy plaintext values pass through maybeDecrypt() unchanged.
 *
 * Key source: VAR_ENCRYPTION_KEY env var (64 hex chars = 32 bytes).
 * Rotation (Slice 3, gated OFF): VAR_ENCRYPTION_KEY_NEXT +
 * VAR_ENCRYPTION_KEY_ID name the next key for dual-read; v2 writes
 * additionally require VAR_ENCRYPTION_WRITE_V2=true and must not be
 * enabled in production until custody + approval gates pass.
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
const PREFIX_V2 = "v2:";
export const CURRENT_KEY_ID = "k1";
const KEY_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const KEY_HEX_RE = /^[0-9a-fA-F]{64}$/;

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

function parseKey(hex: string | undefined): Buffer | null {
  const v = hex?.trim();
  if (!v || !KEY_HEX_RE.test(v)) return null;
  return Buffer.from(v, "hex");
}

function getKey(): Buffer | null {
  return parseKey(process.env.VAR_ENCRYPTION_KEY);
}

/** Keyring for dual-read: k1 = current key; VAR_ENCRYPTION_KEY_ID names the
 * next key (VAR_ENCRYPTION_KEY_NEXT), or the current key after promotion
 * when NEXT is no longer set. Unknown keyIds fail closed. */
function keyForId(keyId: string): Buffer | null {
  const nextId = process.env.VAR_ENCRYPTION_KEY_ID?.trim();
  if (nextId && keyId === nextId) {
    return parseKey(process.env.VAR_ENCRYPTION_KEY_NEXT) ?? getKey();
  }
  if (keyId === CURRENT_KEY_ID) return getKey();
  return null;
}

export function encryptionVersion(value: string): "v1" | "v2" | "plaintext" {
  if (value.startsWith(PREFIX_V2)) return "v2";
  if (value.startsWith(PREFIX)) return "v1";
  return "plaintext";
}

/** Key id a stored value was encrypted under, or null for plaintext. */
export function storedKeyId(value: string): string | null {
  if (value.startsWith(PREFIX)) return CURRENT_KEY_ID;
  if (value.startsWith(PREFIX_V2)) return value.split(":")[1] ?? null;
  return null;
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX) || value.startsWith(PREFIX_V2);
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

/**
 * Encrypt in v2 rotation format. HARD GATE: throws unless
 * VAR_ENCRYPTION_WRITE_V2=true AND a next key + id are configured.
 * Production writes stay v1 (encrypt()) until custody/approval gates pass.
 * AAD context (prefer "table:rowId:field", fallback "table:field:ownerId")
 * is stored base64url-encoded and authenticated by GCM; readers may assert
 * the expected context via decrypt(value, expectedAad).
 */
export function encryptV2(plaintext: string, aad: string): string {
  const keyId = process.env.VAR_ENCRYPTION_KEY_ID?.trim() ?? "";
  const key = parseKey(process.env.VAR_ENCRYPTION_KEY_NEXT);
  if (process.env.VAR_ENCRYPTION_WRITE_V2 !== "true" || !key || !KEY_ID_RE.test(keyId)) {
    throw new Error(
      "v2 writes are gated off (requires VAR_ENCRYPTION_WRITE_V2=true, VAR_ENCRYPTION_KEY_NEXT and VAR_ENCRYPTION_KEY_ID); refusing to write v2"
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const aadB64 = Buffer.from(aad, "utf8").toString("base64url");
  return `${PREFIX_V2}${keyId}:${aadB64}:${iv.toString("hex")}:${tag.toString("hex")}:${ct.toString("hex")}`;
}

function decryptV2(stored: string, expectedAad?: string): string {
  const parts = stored.slice(PREFIX_V2.length).split(":");
  if (parts.length !== 5) {
    if (isProduction()) throw new Error("Stored secret is malformed (expected v2:<keyId>:<aad>:<iv>:<tag>:<ciphertext>)");
    return stored;
  }
  const [keyId, aadB64, ivHex, tagHex, ctHex] = parts;
  const aad = Buffer.from(aadB64, "base64url").toString("utf8");
  if (expectedAad !== undefined && aad !== expectedAad) {
    throw new Error("Stored secret AAD context mismatch; refusing to decrypt");
  }
  const key = KEY_ID_RE.test(keyId) ? keyForId(keyId) : null;
  if (!key) {
    if (isProduction()) {
      throw new Error(`No key configured for stored secret keyId "${keyId}"; cannot decrypt stored secret`);
    }
    return stored;
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(ctHex, "hex")), decipher.final()]).toString("utf8");
  } catch (err) {
    if (isProduction()) {
      throw new Error("Failed to decrypt stored secret (wrong key or AAD mismatch?)", { cause: err });
    }
    return stored;
  }
}

export function decrypt(stored: string, expectedAad?: string): string {
  if (stored.startsWith(PREFIX_V2)) return decryptV2(stored, expectedAad);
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
export function maybeDecrypt(value: string, expectedAad?: string): string {
  return isEncrypted(value) ? decrypt(value, expectedAad) : value;
}
