import assert from "node:assert/strict";
import { scrubSentryEvent, sentryOptions } from "../src/lib/sentry-scrub";
import { gateFor } from "../src/lib/admin/permissions";
const event = scrubSentryEvent({
  message: "failed for user@example.com Bearer abc.def",
  user: { email: "user@example.com", id: "1" },
  request: { url: "https://www.syncbay.app/x?token=secret123", cookies: { session: "x" }, data: { password: "x" }, headers: { authorization: "Bearer x", "x-ok": "yes" } },
  extra: { api_key: "x", nested: { email: "a@b.com" } },
} as never);
const text = JSON.stringify(event);
assert(!text.includes("user@example.com") && !text.includes("secret123") && !text.includes("Bearer x"));
assert.equal((event as never as {user?: unknown}).user, undefined);
assert.equal(sentryOptions(undefined).enabled, false);
assert.equal(sentryOptions("https://example.invalid/1").sendDefaultPii, false);
assert.equal(sentryOptions("https://example.invalid/1").tracesSampleRate, 0);
assert.equal(typeof sentryOptions("https://example.invalid/1").beforeSend, "function");
// The staff Sentry test trigger is reason-gated to SUPER_ADMIN/ADMIN only.
assert.equal(gateFor("SUPER_ADMIN", "ops.sentry_test"), "reason");
assert.equal(gateFor("ADMIN", "ops.sentry_test"), "reason");
for (const role of ["SUPPORT", "MODERATOR", "BILLING", "VIEWER"] as const) {
  assert.equal(gateFor(role, "ops.sentry_test"), null, `${role} must not trigger Sentry test`);
}
assert.equal(gateFor(null, "ops.sentry_test"), null);
console.log("sentry scrub ok");
