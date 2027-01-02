#!/usr/bin/env node
// IndexNow submission for syncbay.app (Bing, DuckDuckGo via Bing, Yandex, etc.).
// The key is public by design: it must be hosted at
// https://www.syncbay.app/<key>.txt for engines to verify ownership.
//
// Usage:
//   node scripts/indexnow-submit.mjs            # dry run, prints payload
//   node scripts/indexnow-submit.mjs --submit   # POST to api.indexnow.org
//   node scripts/indexnow-submit.mjs --submit https://www.syncbay.app/pricing
//
// Run --submit only after the key file is live in production. Submitting
// before that fails ownership verification and wastes the ping.

const HOST = "www.syncbay.app";
const KEY = "c5daa3249de6d35f89c674f36cdd097b";
const KEY_LOCATION = `https://${HOST}/${KEY}.txt`;

const DEFAULT_URLS = [
  `https://${HOST}/`,
  `https://${HOST}/pricing`,
  `https://${HOST}/docs`,
  `https://${HOST}/templates`,
  `https://${HOST}/enterprise`,
  `https://${HOST}/compare`,
  `https://${HOST}/roadmap`,
  `https://${HOST}/llms.txt`,
];

const args = process.argv.slice(2);
const submit = args.includes("--submit");
const urls = args.filter((a) => a.startsWith("https://"));
const urlList = urls.length > 0 ? urls : DEFAULT_URLS;

for (const url of urlList) {
  if (new URL(url).host !== HOST) {
    console.error(`Refusing to submit non-${HOST} URL: ${url}`);
    process.exit(1);
  }
}

const payload = { host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList };

if (!submit) {
  console.log("Dry run (pass --submit to send). Payload:");
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify(payload),
});

// IndexNow: 200 = received, 202 = received, key validation pending.
console.log(`IndexNow responded ${res.status} ${res.statusText}`);
if (res.status !== 200 && res.status !== 202) {
  console.error(await res.text());
  process.exit(1);
}
console.log(`Submitted ${urlList.length} URL(s) for ${HOST}.`);
