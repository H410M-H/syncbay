/**
 * F-03/F-04/F-06 security quick wins:
 * - VIEWER cannot mint tokens; scope capped by role; tokens expire.
 * - DB seed customSql restricted to OWNER/ADMIN, VIEWER cannot seed.
 * - GitHub webhook exact repo + exact branch match, delivery dedupe.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  effectiveScope,
  isScopeAllowedForRole,
  isTokenScope,
  scopeCeilingForRole,
  tokenExpiryFromDays,
} from "../src/lib/api/token-scope";

// F-03 scope ceiling
assert.equal(scopeCeilingForRole("VIEWER"), null);
assert.equal(scopeCeilingForRole("MEMBER"), "DEPLOY_ONLY");
assert.equal(scopeCeilingForRole("ADMIN"), "FULL_ACCESS");
assert.equal(scopeCeilingForRole("OWNER"), "FULL_ACCESS");
assert.equal(isScopeAllowedForRole("FULL_ACCESS", "VIEWER"), false);
assert.equal(isScopeAllowedForRole("READ_ONLY", "VIEWER"), false);
assert.equal(isScopeAllowedForRole("FULL_ACCESS", "MEMBER"), false);
assert.equal(isScopeAllowedForRole("DEPLOY_ONLY", "MEMBER"), true);
assert.equal(isScopeAllowedForRole("FULL_ACCESS", "ADMIN"), true);
assert.equal(effectiveScope("FULL_ACCESS", "MEMBER"), "DEPLOY_ONLY");
assert.equal(effectiveScope("FULL_ACCESS", "VIEWER"), null);
assert.equal(effectiveScope("READ_ONLY", "OWNER"), "READ_ONLY");
assert.equal(isTokenScope("FULL_ACCESS"), true);
assert.equal(isTokenScope("admin"), false);
assert.equal(isTokenScope(undefined), false);

// F-03 expiry: default 90d, bounded 1..365, invalid rejected
const now = new Date("2026-12-27T00:00:00Z");
assert.equal(tokenExpiryFromDays(undefined, now)?.toISOString(), "2027-03-27T00:00:00.000Z");
assert.equal(tokenExpiryFromDays(1, now)?.toISOString(), "2026-12-28T00:00:00.000Z");
assert.equal(tokenExpiryFromDays(0, now), null);
assert.equal(tokenExpiryFromDays(366, now), null);
assert.equal(tokenExpiryFromDays(1.5, now), null);
assert.equal(tokenExpiryFromDays("90", now), null);

// Source-level guards (routes need a DB/session to exercise directly)
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const tokensRoute = read("src/app/api/v1/tokens/route.ts");
assert.ok(!tokensRoute.includes('body.scope || "FULL_ACCESS"'), "no FULL_ACCESS default");
assert.ok(tokensRoute.includes("isScopeAllowedForRole"), "REST token creation caps scope by role");
assert.ok(tokensRoute.includes("expiresAt"), "REST token creation sets expiry");

const authToken = read("src/lib/api/auth-token.ts");
assert.ok(authToken.includes("workspaceMember.findUnique"), "bearer validation re-checks membership");
assert.ok(authToken.includes("expiresAt"), "bearer validation checks expiry");
assert.ok(authToken.includes("effectiveScope"), "bearer validation caps scope by current role");

const seed = read("src/app/api/v1/databases/[id]/seed/route.ts");
assert.ok(seed.includes('member.role !== "OWNER" && member.role !== "ADMIN"'), "customSql OWNER/ADMIN only");
assert.ok(seed.includes('member.role === "VIEWER"'), "VIEWER cannot seed");

const webhook = read("src/app/api/webhooks/github/route.ts");
assert.ok(!webhook.includes("contains: fullName"), "no substring repo match");
assert.ok(!webhook.includes('branch: "master"') && !webhook.includes('branch: "main"'), "no main/master interchange");
assert.ok(webhook.includes("githubWebhookDelivery.create"), "delivery-id dedupe claim");
assert.ok(webhook.includes('"P2002"'), "duplicate delivery acknowledged");

console.log("verify-security-quick-wins: all assertions passed");
