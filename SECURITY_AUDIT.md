# Syncbay Security Audit

**Date:** 2026-12-17
**Auditor:** Claude Sonnet 4.6 (automated static review)
**Scope:** Authentication guards, authorization, injection risks, secrets handling, rate limiting, proxy auth, HMAC verification, admin enforcement

---

## Summary

| Severity | Count |
|----------|-------|
| HIGH     | 2     |
| MED      | 3     |
| LOW      | 3     |
| **Total**| **8** |

---

## Findings

---

### FINDING-01

**File:Line:** `src/app/api/v1/tokens/route.ts:17-18` (token creation) + `src/app/api/v1/services/route.ts:71`, `projects/route.ts:48`, `databases/route.ts:43`, `deployments/route.ts:69`

**Severity:** HIGH

**Description:** REST API v1 endpoints enforce only token *scope* (READ_ONLY / DEPLOY_ONLY / FULL_ACCESS), not the authenticated user's *workspace member role* (VIEWER / MEMBER / ADMIN / OWNER). Token creation accepts an arbitrary `scope` value from the request body with no role check:

```ts
const scope = body.scope || "FULL_ACCESS";
```

A VIEWER workspace member can POST to `/api/v1/tokens` and self-assign a FULL_ACCESS token, then use that token to:
- Create services (`POST /api/v1/services`) — only checks `DEPLOY_ONLY || FULL_ACCESS` scope, not role
- Create projects (`POST /api/v1/projects`) — only checks `FULL_ACCESS` scope
- Create databases (`POST /api/v1/databases`) — only checks `FULL_ACCESS` scope
- Trigger deployments (`POST /api/v1/deployments`) — only checks `DEPLOY_ONLY || FULL_ACCESS` scope

The tRPC layer properly gates these same operations on workspace role (OWNER/ADMIN for mutations). The REST API layer does not, creating an authorization bypass path for any workspace member.

**Recommended Fix:**
1. In `validateBearerToken` or at each REST endpoint, resolve the token owner's workspace member role and reject write operations for VIEWER/unauthorized roles, mirroring the tRPC `loadDatabaseForUser` / `workspace.members` role pattern.
2. In `POST /api/v1/tokens`, validate `scope` against `ApiTokenScope` enum values server-side and restrict FULL_ACCESS tokens to OWNER/ADMIN roles.

---

### FINDING-02

**File:Line:** `src/app/api/v1/databases/[id]/seed/route.ts:70-125`

**Severity:** HIGH

**Description:** The seed endpoint executes arbitrary user-supplied SQL (`body.customSql`) directly against a managed database with no role gate and no safe-mode filtering. Authorization only checks workspace membership (`workspace.members.some({ userId })`), so any VIEWER can execute unrestricted DDL/DML. This bypasses the query-studio engine's explicit role and safe-mode controls:

```ts
// query-studio (correctly gated):
if (!role || role === "VIEWER") throw new TRPCError({ code: "FORBIDDEN" });
if (input.mode === "write" && !WRITE_ROLES.has(role)) throw new TRPCError({ code: "FORBIDDEN" });

// seed endpoint (no equivalent check):
const dbRecord = await db.databaseInstance.findFirst({
  where: { id: databaseId, environment: { project: { deletedAt: null,
    workspace: { members: { some: { userId: session.user.id } } } } } },
});
// ... directly executes customSql
```

Impact: a VIEWER member can run `DROP TABLE`, `TRUNCATE`, `DELETE FROM users`, `ALTER TABLE`, etc. on any managed PostgreSQL database in their workspace. Additionally, PostgreSQL error messages (which can embed connection string fragments or query context) are returned verbatim via `{ error: err.message }`.

**Recommended Fix:**
1. Resolve the caller's workspace role (same query as `loadDatabaseForUser` in `query-studio.ts`) and require at minimum MEMBER or ADMIN for `customSql`; require OWNER/ADMIN for DDL/destructive statements.
2. For `customSql`, apply the same safe-mode destructive-command filter used by the query-studio engine.
3. Wrap `customSql` execution in a PostgreSQL transaction with rollback by default (opt-in commit for intentional writes).
4. Replace `{ error: err.message }` with a sanitized message: `{ error: "Seed execution failed" }`.

---

### FINDING-03

**File:Line:** `src/lib/edge/waf.ts:50-74` / in-process `memoryRateCounter`

**Severity:** MED

**Description:** The CLAUDE.md explicitly states: *"production has no Upstash, so the counter is per Lambda instance there."* In a multi-instance Lambda environment, each instance maintains a separate in-process rate-limit counter. With N concurrent Lambda instances, an attacker can send N × limit requests before any single instance blocks them — the global effective rate limit is unbounded with enough Lambda concurrency.

The in-process `memoryRateCounter` path is also reached when PLATFORM_REDIS_URL is configured but Redis is unavailable (the catch block falls through silently), creating a silent degradation that is not surfaced to operators.

**Recommended Fix:**
1. Configure `PLATFORM_REDIS_URL` or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` in the production environment so rate-limit counters are shared across Lambda instances.
2. Add a startup or health-check warning when `RATE_LIMIT` WAF rules are present but no shared rate-limit backend is configured.
3. Log a warning (not just silently fall back) when Redis is unavailable and the in-process counter is used as fallback.

---

### FINDING-04

**File:Line:** `src/app/api/v1/deployments/route.ts:62,183` · `projects/route.ts:40,85` · `tokens/route.ts:53,85` · `services/route.ts:64,125` · `databases/route.ts:35,139` · `databases/[id]/seed/route.ts:133`

**Severity:** MED

**Description:** All REST API v1 error handlers return raw exception messages directly to the caller:

```ts
return NextResponse.json({ error: err.message }, { status: ... });
```

Prisma errors include table names, column names, constraint names, and sometimes connection details. PostgreSQL errors from the seed endpoint (`pg` client) can include partial query text and connection metadata. These leaks assist attackers in mapping the database schema and identifying injection points.

An additional issue: the HTTP status selection `err.message.includes("token") ? 401 : 400` is a string-match oracle — if a non-auth DB error happens to contain the word "token", the response code is incorrectly 401, potentially confusing legitimate clients and leaking information about internal token-handling paths.

**Recommended Fix:**
1. Replace raw `err.message` returns with generic user-facing messages (e.g., `"Request failed"`, `"Database error"`), and log the full error server-side with a trace ID.
2. Replace the `err.message.includes("token")` status detection with explicit error subclasses or typed throws.
3. For the seed route, catch `pg` errors and return only `{ error: "Seed execution failed" }`.

---

### FINDING-05

**File:Line:** `src/lib/edge/waf.ts:78-87` · `src/server/staff-procedure.ts:37`

**Severity:** MED

**Description:** IP address extraction takes `x-forwarded-for`'s *first* entry as the client IP in fallback paths:

```ts
// waf.ts – used for WAF access control decisions:
const forwarded = headers.get("x-forwarded-for");
return forwarded ? forwarded.split(",")[0].trim() : "";

// staff-procedure.ts – used for staff audit logging:
const ip = ctx.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || ...
```

The first XFF entry is attacker-controlled — any client can send `X-Forwarded-For: 1.2.3.4` to impersonate an IP. When Cloudflare (`cf-connecting-ip`) or ALB (`INGRESS_PROVIDER=alb` last-entry path) are not the active ingress (e.g., during local testing, incident response, or if ALB is accessed directly without setting the env var), the WAF IP_ALLOW, IP_BLOCK, GEO_BLOCK, and RATE_LIMIT rules all use the spoofed value. For the staff procedure, spoofed IPs corrupt the audit trail for access reviews.

**Recommended Fix:**
1. For WAF enforcement, enforce `INGRESS_PROVIDER` to always be set in production and reject requests with no trusted ingress header rather than falling back to user-controlled headers.
2. For staff audit logging, use the same `clientIpFrom()` helper from `waf.ts` (which handles ALB/Cloudflare cases) rather than a separate inline extraction.
3. Consider adding a startup check that warns when `INGRESS_PROVIDER` is unset in production.

---

### FINDING-06

**File:Line:** `src/server/routers/query-studio.ts:68` · `src/server/routers/query-studio.ts:95`

**Severity:** LOW

**Description:** Database engine errors are returned verbatim in tRPC error messages:

```ts
// execute:
throw new TRPCError({ code: "BAD_REQUEST", message: err.message || "Query execution failed" });

// getSchema:
throw new TRPCError({ code: "BAD_REQUEST", message: `Schema introspection failed: ${err.message}` });
```

PostgreSQL and MySQL error messages can include table names, column details, data type constraints, and partial query text. Even authenticated MEMBER-role users (who cannot directly read the connection URL) can enumerate schema information through deliberately invalid queries.

**Recommended Fix:**
Replace with sanitized messages: `"Query execution failed"` and `"Schema introspection failed"`. Log the full error server-side with the user ID and database ID for debugging.

---

### FINDING-07

**File:Line:** `src/server/trpc.ts:40-52`

**Severity:** LOW

**Description:** The in-memory suspension cache (`suspendedCache`, TTL 30 s) is per-process. In a multi-Lambda serverless deployment, each Lambda instance holds its own cache. When a user is suspended:

- Existing warm instances serve the cached "not suspended" state for up to 30 s.
- Cold-starting instances make a fresh DB check on first request and correctly block the user — but each new instance resets the 30 s clock.

In a high-traffic scenario with many Lambda instances, a suspended user can effectively keep access by ensuring at least one cold instance is always serving them, as each cold start grants a fresh 30-second window.

**Recommended Fix:**
The cache is an intentional performance trade-off; document the 30-second window explicitly in operational runbooks. For higher-assurance suspension (e.g., abuse/security incidents), expose a cache-bypass mechanism or write a short-TTL "suspended" flag to a shared Redis instance (`PLATFORM_REDIS_URL`) that the cache checks before serving a stale "not suspended" hit.

---

### FINDING-08

**File:Line:** `src/app/api/v1/tokens/route.ts:17-18`

**Severity:** LOW

**Description:** The `scope` field in the token-creation endpoint is passed directly to Prisma without server-side enum validation:

```ts
const scope = body.scope || "FULL_ACCESS";
// ...
scope: scope,
```

If an unrecognized value is passed, Prisma throws a validation error whose message is returned verbatim to the caller (see FINDING-04). This allows unauthenticated enumeration of valid scope values by probing the error messages.

Additionally, there is no length or character constraint on `body.name` (the token name), enabling excessively long names that may cause DB truncation or other unexpected behavior.

**Recommended Fix:**
1. Validate `scope` against an explicit allowlist (`["READ_ONLY", "DEPLOY_ONLY", "FULL_ACCESS"]`) before the DB call.
2. Enforce a maximum length on `body.name` (e.g., 100 characters) server-side.

---

## Notes

- **query-studio.ts role enforcement** is correct: VIEWER is blocked from all queries; write mode requires OWNER/ADMIN.
- **runner HMAC verification** (`runner/src/request-auth.ts`) is well-implemented: timing-safe comparison, nonce cache, 5-minute replay window, canonical string bound to method+path+body.
- **proxy-auth.ts** (both control plane and runner) is correctly implemented: port-bound HMAC token, timing-safe comparison, ±5-minute window.
- **staff-procedure.ts** gate enforcement is correct: NOT_FOUND for non-staff, DENIED audit row for missing permission, reason/confirm gates properly enforced, every mutation audits.
- **enforcement.ts** has no missing checks for the suspension/takedown paths themselves; `setServicePaused` is the single stop path.
- **edge-register/route.ts** correctly returns 401 without a secret in production (`process.env.NODE_ENV !== "production"` gate for the no-secret case).
