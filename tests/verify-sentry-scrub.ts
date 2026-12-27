import assert from "node:assert/strict";
import { scrubSentryEvent, sentryOptions } from "../src/lib/sentry-scrub";
const event = scrubSentryEvent({
  message: "failed for user@example.com Bearer abc.def Forwarded: for=203.0.113.7;proto=https x-vercel-proxied-for: 203.0.113.7 server_name=iad1-instance-9",
  server_name: "iad1-instance-9",
  user: { email: "user@example.com", id: "1", ip_address: "203.0.113.7", geo: { city: "Lahore", country_code: "PK" } },
  request: { url: "https://www.syncbay.app/x?token=secret123", cookies: { session: "x" }, data: { password: "x" }, env: { REMOTE_ADDR: "203.0.113.7", SERVER_NAME: "iad1-instance-9" }, headers: { authorization: "Bearer x", Forwarded: "for=203.0.113.7;proto=https;by=198.51.100.2", "x-forwarded-for": "203.0.113.7, 198.51.100.2", "x-real-ip": "203.0.113.7", "x-vercel-proxied-for": "203.0.113.7", "x-vercel-ip-city": "Lahore", "x-vercel-ip-country": "PK", "x-vercel-ip-latitude": "31.5204", "x-ok": "yes" } },
  extra: { api_key: "x", Ip: "203.0.113.7", ip_address: "203.0.113.7", geo: { city: "Lahore" }, server_name: "iad1-instance-9", nested: { email: "a@b.com", hostname: "iad1-instance-9" } },
} as never);
const text = JSON.stringify(event);
assert(!text.includes("user@example.com") && !text.includes("secret123") && !text.includes("Bearer x"));
// Client IPs from Forwarded / X-Forwarded-For / X-Real-IP must not survive.
assert(!text.includes("203.0.113.7") && !text.includes("198.51.100.2"));
const headers = (event as never as { request: { headers: Record<string, string> } }).request.headers;
assert.equal(headers.Forwarded, undefined);
assert.equal(headers["x-forwarded-for"], undefined);
// Vercel proxy/geo headers, server_name and geo must not survive either.
assert.equal(headers["x-vercel-proxied-for"], undefined);
assert.equal(headers["x-vercel-ip-city"], undefined);
assert.equal(headers["x-vercel-ip-country"], undefined);
assert.equal(headers["x-vercel-ip-latitude"], undefined);
assert(!text.includes("Lahore") && !text.includes("31.5204") && !text.includes("iad1-instance-9"));
assert.equal((event as never as { server_name?: unknown }).server_name, undefined);
assert.equal((event as never as { request: { env?: unknown } }).request.env, undefined);
assert.equal(headers["x-ok"], "yes");
assert.equal((event as never as {user?: unknown}).user, undefined);
assert.equal(sentryOptions(undefined).enabled, false);
assert.equal(sentryOptions("https://example.invalid/1").sendDefaultPii, false);
assert.equal(sentryOptions("https://example.invalid/1").tracesSampleRate, 0);
assert.equal(typeof sentryOptions("https://example.invalid/1").beforeSend, "function");
console.log("sentry scrub ok");
