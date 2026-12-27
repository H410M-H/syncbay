/**
 * Truth/P0 guards:
 * - CLI never fabricates status/logs/db output; errors exit non-zero.
 * - Fake smart-crons engine and its route are gone.
 * - Footer anchors work from subpages (/#...).
 * - /docs and /compare carry their own canonical + OG/Twitter.
 * - FAQPage JSON-LD only where the FAQ is visible (home).
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { pageMetadata } from "../src/lib/page-metadata";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const cli = read("src/cli/index.ts");
for (const fake of ["Simulated", "6 POPs", "100% HEALTHY", "db_pg_default", "postgres-prod", "Application initialized and listening"]) {
  assert.ok(!cli.includes(fake), `CLI must not contain fabricated output: ${fake}`);
}
assert.ok(cli.includes("does not invent it offline"), "status explains offline honesty");
assert.ok(cli.includes("does not fabricate them offline"), "logs explains offline honesty");
assert.ok(cli.includes("does not invent them offline"), "db explains offline honesty");

assert.equal(existsSync(new URL("../src/lib/crons/smart-crons.ts", import.meta.url)), false, "smart-crons deleted");
assert.equal(existsSync(new URL("../src/app/api/cron/smart-runner/route.ts", import.meta.url)), false, "smart-runner route deleted");

const footer = read("src/components/marketing/landing-footer.tsx");
assert.ok(!footer.includes('href: "#'), "no bare footer anchors");
assert.ok(footer.includes('href: "/#services"'), "footer anchors are root-relative");

const docs = pageMetadata({ title: "Documentation", description: "d", path: "/docs" });
assert.equal(docs.alternates?.canonical, "https://www.syncbay.app/docs");
assert.equal((docs.openGraph as { url?: string })?.url, "https://www.syncbay.app/docs");
assert.equal((docs.twitter as { title?: string })?.title, "Documentation");
assert.ok(read("src/app/docs/layout.tsx").includes('path: "/docs"'), "docs uses pageMetadata");
assert.ok(read("src/app/compare/page.tsx").includes('path: "/compare"'), "compare uses pageMetadata");

const layout = read("src/app/layout.tsx");
assert.ok(!layout.includes('"@type": "FAQPage"'), "no site-wide FAQPage JSON-LD");
assert.ok(read("src/app/page.tsx").includes('"FAQPage"'), "FAQPage JSON-LD on home where FAQ is visible");

console.log("verify-truth-p0: all assertions passed");
