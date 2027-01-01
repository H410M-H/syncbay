/**
 * OAuth/PAT token encryption helpers (J5 Slice 2).
 * Stored Account.access_token / refresh_token / id_token are AES-256-GCM
 * "v1:" ciphertext via env-encryption; legacy plaintext dual-reads.
 */
import { encrypt, isEncrypted, maybeDecrypt } from "./env-encryption";

export function encryptNullableToken(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return value ?? null;
  return isEncrypted(value) ? value : encrypt(value);
}

export function decryptNullableToken(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return value ?? null;
  return maybeDecrypt(value);
}

export interface AccountTokenFields {
  access_token?: string | null;
  refresh_token?: string | null;
  id_token?: string | null;
}

/** Encrypt token fields null-safely; already-encrypted values pass through. */
export function encryptAccountTokenFields<T extends AccountTokenFields>(account: T): T {
  // Preserve null/undefined exactly (AdapterAccount fields are
  // string | undefined; Prisma fields are string | null).
  const enc = (v: string | null | undefined) =>
    v ? (encryptNullableToken(v) ?? v) : v;
  return {
    ...account,
    access_token: enc(account.access_token),
    refresh_token: enc(account.refresh_token),
    id_token: enc(account.id_token),
  };
}

/**
 * Prepare an OAuth account row for the adapter's linkAccount. Encryption is
 * fail-closed (encrypt() throws in production when VAR_ENCRYPTION_KEY is
 * missing/malformed); that must never fail the whole sign-in callback
 * ("Authentication error: Callback"). On encryption failure, link the
 * account with token fields nulled — never plaintext — and report via
 * onError so the misconfiguration is visible in logs/Sentry. The jwt
 * callback re-upserts tokens on later sign-ins once the key is fixed.
 */
export function prepareAccountForLink<T extends AccountTokenFields>(
  account: T,
  onError?: (error: unknown) => void
): T {
  try {
    return encryptAccountTokenFields(account);
  } catch (error) {
    onError?.(error);
    return {
      ...account,
      access_token: account.access_token ? null : account.access_token,
      refresh_token: account.refresh_token ? null : account.refresh_token,
      id_token: account.id_token ? null : account.id_token,
    };
  }
}

export type StoredTokenState = "valid" | "revoked" | "unknown" | "decrypt-failed";

/**
 * Decrypt-before-check: ciphertext must never reach the GitHub token check,
 * whose 401 path deletes the stored token. A decrypt failure is NOT revoked.
 */
export async function evaluateStoredToken(
  stored: string,
  check: (token: string) => Promise<"valid" | "revoked" | "unknown">
): Promise<{ state: StoredTokenState; token: string | null }> {
  let token: string;
  try {
    token = maybeDecrypt(stored);
  } catch {
    return { state: "decrypt-failed", token: null };
  }
  if (isEncrypted(token)) return { state: "decrypt-failed", token: null };
  const state = await check(token);
  return { state, token: state === "revoked" ? null : token };
}
