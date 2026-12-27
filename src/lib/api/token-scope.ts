/**
 * API-token scope ceiling by workspace role (F-03).
 *
 * A token must never grant more than its owner's current workspace role:
 * VIEWERs cannot mint tokens at all, MEMBERs are capped at DEPLOY_ONLY,
 * and only OWNER/ADMIN may hold FULL_ACCESS. The ceiling is enforced both
 * at creation time and again on every bearer-token validation, so a role
 * downgrade (or membership removal) takes effect immediately.
 */

export type TokenScope = "READ_ONLY" | "DEPLOY_ONLY" | "FULL_ACCESS";
export type WorkspaceRoleName = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

const SCOPE_RANK: Record<TokenScope, number> = {
  READ_ONLY: 0,
  DEPLOY_ONLY: 1,
  FULL_ACCESS: 2,
};

export const TOKEN_SCOPES: readonly TokenScope[] = ["READ_ONLY", "DEPLOY_ONLY", "FULL_ACCESS"];

export function isTokenScope(value: unknown): value is TokenScope {
  return typeof value === "string" && (TOKEN_SCOPES as readonly string[]).includes(value);
}

/** Highest scope a role may mint/hold, or null when the role may not use tokens. */
export function scopeCeilingForRole(role: WorkspaceRoleName): TokenScope | null {
  switch (role) {
    case "OWNER":
    case "ADMIN":
      return "FULL_ACCESS";
    case "MEMBER":
      return "DEPLOY_ONLY";
    case "VIEWER":
      return null;
  }
}

export function isScopeAllowedForRole(scope: TokenScope, role: WorkspaceRoleName): boolean {
  const ceiling = scopeCeilingForRole(role);
  return ceiling !== null && SCOPE_RANK[scope] <= SCOPE_RANK[ceiling];
}

/** Effective scope after applying the owner's current role ceiling. */
export function effectiveScope(scope: TokenScope, role: WorkspaceRoleName): TokenScope | null {
  const ceiling = scopeCeilingForRole(role);
  if (ceiling === null) return null;
  return SCOPE_RANK[scope] <= SCOPE_RANK[ceiling] ? scope : ceiling;
}

export const DEFAULT_TOKEN_TTL_DAYS = 90;
export const MAX_TOKEN_TTL_DAYS = 365;

/**
 * Resolve a requested token lifetime. Returns an expiry Date, or null when
 * the request is invalid. New tokens always expire; there is no
 * "never expires" option.
 */
export function tokenExpiryFromDays(days: unknown, now: Date = new Date()): Date | null {
  const value = days === undefined || days === null ? DEFAULT_TOKEN_TTL_DAYS : days;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_TOKEN_TTL_DAYS) {
    return null;
  }
  return new Date(now.getTime() + value * 24 * 60 * 60 * 1000);
}
