import assert from "node:assert/strict";
import { scrubSentryEvent, sentryOptions } from "../src/lib/sentry-scrub";
const event = scrubSentryEvent({
  message: "failed for user@example.com Bearer abc.def Forwarded: for=203.0.113.7;proto=https",
  user: { email: "user@example.com", id: "1" },
  request: { url: "https://www.syncbay.app/x?token=secret123", cookies: { session: "x" }, data: { password: "x" }, headers: { authorization: "Bearer x", Forwarded: "for=203.0.113.7;proto=https;by=198.51.100.2", "x-forwarded-for": "203.0.113.7, 198.51.100.2", "x-real-ip": "203.0.113.7", "x-ok": "yes" } },
  extra: { api_key: "x", nested: { email: "a@b.com" } },
} as never);
const text = JSON.stringify(event);
assert(!text.includes("user@example.com") && !text.includes("secret123") && !text.includes("Bearer x"));
// Client IPs from Forwarded / X-Forwarded-For / X-Real-IP must not survive.
assert(!text.includes("203.0.113.7") && !text.includes("198.51.100.2"));
const headers = (event as never as { request: { headers: Record<string, string> } }).request.headers;
assert.equal(headers.Forwarded, undefined);
assert.equal(headers["x-forwarded-for"], undefined);
assert.equal(headers["x-ok"], "yes");
assert.equal((event as never as {user?: unknown}).user, undefined);
assert.equal(sentryOptions(undefined).enabled, false);
assert.equal(sentryOptions("https://example.invalid/1").sendDefaultPii, false);
assert.equal(sentryOptions("https://example.invalid/1").tracesSampleRate, 0);
assert.equal(typeof sentryOptions("https://example.invalid/1").beforeSend, "function");
console.log("sentry scrub ok");
