import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  createRateLimiter,
  generateUnsubscribeToken,
  hashUnsubscribeToken,
  isNewsletterSource,
  isPlausibleUnsubscribeToken,
  normalizeNewsletterEmail,
} from "../src/lib/newsletter-core";

// --- Email normalization / validation ---
assert.equal(normalizeNewsletterEmail("  User@Example.COM "), "user@example.com");
assert.equal(normalizeNewsletterEmail("a.b+tag@sub.example.co.uk"), "a.b+tag@sub.example.co.uk");
for (const bad of [
  "",
  "no-at-sign",
  "two@@example.com",
  "@example.com",
  "user@",
  "user@example",
  "user@.example.com",
  "user@example.com.",
  "user name@example.com",
  "user@exa mple.com",
  ".user@example.com",
  "user.@example.com",
  "user@-example.com",
  "user@example.c",
  `${"a".repeat(65)}@example.com`,
  null,
  undefined,
  42,
  {},
]) {
  assert.equal(normalizeNewsletterEmail(bad), null, `rejects ${JSON.stringify(bad)}`);
}

// --- Sources ---
assert.equal(isNewsletterSource("footer"), true);
assert.equal(isNewsletterSource("changelog"), true);
assert.equal(isNewsletterSource("popup"), false);
assert.equal(isNewsletterSource(undefined), false);

// --- Unsubscribe token: raw token is never what gets stored ---
const token = generateUnsubscribeToken();
assert.ok(isPlausibleUnsubscribeToken(token));
assert.notEqual(generateUnsubscribeToken(), token, "tokens are random");
const hash = hashUnsubscribeToken(token);
assert.match(hash, /^[0-9a-f]{64}$/);
assert.notEqual(hash, token);
assert.equal(hashUnsubscribeToken(token), hash, "hash is deterministic for lookup");
assert.equal(isPlausibleUnsubscribeToken("short"), false);
assert.equal(isPlausibleUnsubscribeToken("has spaces in it has spaces in it!!"), false);
assert.equal(isPlausibleUnsubscribeToken(null), false);

// --- Rate limiter ---
const limited = createRateLimiter(3, 60_000);
const t0 = 1_700_000_000_000;
assert.equal(limited("1.2.3.4", t0), false);
assert.equal(limited("1.2.3.4", t0 + 1), false);
assert.equal(limited("1.2.3.4", t0 + 2), false);
assert.equal(limited("1.2.3.4", t0 + 3), true, "4th hit in window is limited");
assert.equal(limited("5.6.7.8", t0 + 3), false, "other IPs unaffected");
assert.equal(limited("1.2.3.4", t0 + 61_000), false, "window slides open again");

// --- Wiring: real backend, no mailto/no-backend copy left in the forms ---
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const footer = read("src/components/marketing/landing-footer.tsx");
assert.ok(footer.includes('<NewsletterForm source="footer" />'), "footer uses the real form");
assert.ok(!/no newsletter backend/i.test(footer), "footer drops no-backend copy");
assert.ok(!footer.includes("subject=Syncbay"), "footer drops mailto subscribe");

const changelog = read("src/app/changelog/page.tsx");
assert.ok(changelog.includes('<NewsletterForm source="changelog" />'), "changelog uses the real form");
assert.ok(!/no newsletter backend/i.test(changelog), "changelog drops no-backend copy");
assert.ok(!changelog.includes("mailto:"), "changelog drops mailto subscribe");

const form = read("src/components/marketing/newsletter-form.tsx");
assert.ok(form.includes('fetch("/api/newsletter"'), "form posts to the API");
assert.ok(form.includes('role="status"'), "form announces success");
assert.ok(form.includes('role="alert"'), "form announces errors");

const route = read("src/app/api/newsletter/route.ts");
assert.ok(route.includes("subscribeToNewsletter"), "route stores the subscriber");
assert.ok(route.includes("429"), "route rate-limits");
assert.ok(route.includes("normalizeNewsletterEmail"), "route validates server-side");

const service = read("src/lib/newsletter.ts");
assert.ok(service.includes("hashUnsubscribeToken(generateUnsubscribeToken())"), "only the token hash is stored");
assert.ok(service.includes("already_subscribed"), "dedupe is handled");
assert.ok(service.includes("resubscribed"), "re-subscribe after unsubscribe reactivates");

const schema = read("prisma/schema.prisma");
assert.ok(schema.includes("model NewsletterSubscriber"), "prisma model exists");
assert.ok(schema.includes('@@map("newsletter_subscribers")'), "table is mapped");

const migration = read(
  "prisma/migrations/20261228000002_newsletter_subscribers/migration.sql",
);
assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS "newsletter_subscribers"'));
assert.ok(migration.includes('"newsletter_subscribers_email_key"'), "email dedupe is a unique index");

console.log("verify-newsletter: ok");
