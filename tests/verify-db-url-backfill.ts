/**
 * J5 Slice 1: DB URL backfill plan — idempotency + dry-run safety.
 * Pure-logic tests; no database, no secret values in output.
 */
import assert from "node:assert";
import {
  classifyValue,
  planDatabaseUrlBackfill,
  tally,
  emptyCounts,
} from "../scripts/encrypt-existing-vars";
import { encrypt } from "../src/lib/crypto/env-encryption";

process.env.VAR_ENCRYPTION_KEY = "a".repeat(64);

const enc = encrypt("postgresql://user:pass@host:5432/db");
assert.ok(enc.startsWith("v1:"));

assert.equal(classifyValue(enc), "encrypted");
assert.equal(classifyValue("postgresql://user:pass@host/db"), "plaintext");
assert.equal(classifyValue(null), "empty");
assert.equal(classifyValue(""), "empty");

const rows = [
  { id: "1", connectionUrl: "postgresql://a", readonlyConnectionUrl: "postgresql://ro" },
  { id: "2", connectionUrl: enc, readonlyConnectionUrl: null },
  { id: "3", connectionUrl: enc, readonlyConnectionUrl: enc },
  { id: "4", connectionUrl: "postgresql://b", readonlyConnectionUrl: enc },
];
const plan = planDatabaseUrlBackfill(rows);
assert.equal(plan.connectionUrl.scanned, 4);
assert.equal(plan.connectionUrl.plaintext, 2);
assert.equal(plan.connectionUrl.alreadyEncrypted, 2);
assert.equal(plan.readonlyConnectionUrl.plaintext, 1);
assert.equal(plan.readonlyConnectionUrl.alreadyEncrypted, 2);
assert.equal(plan.readonlyConnectionUrl.empty, 1);
assert.deepEqual(plan.updates, [
  { id: "1", fields: ["connectionUrl", "readonlyConnectionUrl"] },
  { id: "4", fields: ["connectionUrl"] },
]);

// Plan output must never contain values.
assert.ok(!JSON.stringify(plan).includes("postgresql://"));

// Idempotency: after encrypting planned fields, re-plan finds nothing.
const applied = rows.map((r) => ({
  ...r,
  connectionUrl: classifyValue(r.connectionUrl) === "plaintext" ? encrypt(r.connectionUrl) : r.connectionUrl,
  readonlyConnectionUrl:
    r.readonlyConnectionUrl && classifyValue(r.readonlyConnectionUrl) === "plaintext"
      ? encrypt(r.readonlyConnectionUrl)
      : r.readonlyConnectionUrl,
}));
const replan = planDatabaseUrlBackfill(applied);
assert.equal(replan.updates.length, 0);
assert.equal(replan.connectionUrl.plaintext, 0);
assert.equal(replan.readonlyConnectionUrl.plaintext, 0);

// Tally counts only.
const c = emptyCounts();
tally(c, "x");
tally(c, enc);
tally(c, null);
assert.deepEqual(c, { scanned: 3, plaintext: 1, alreadyEncrypted: 1, empty: 1 });

console.log("verify-db-url-backfill: all assertions passed");
