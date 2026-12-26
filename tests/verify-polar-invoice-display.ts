import assert from "node:assert";
import { mergeInvoiceDisplayRows } from "../src/lib/billing/invoice-display";

const tx = { id: "tx1", polarOrderId: "ord_1", packKey: "starter_10", amountCents: 1089, creditsAdded: 1000, status: "COMPLETED", createdAt: new Date("2026-12-26T15:00:00Z") };
const rows = mergeInvoiceDisplayRows([], [tx]);
assert.equal(rows.length, 1, "Polar top-up must appear when invoices table is empty");
assert.equal(rows[0].status, "PAID");
assert.equal(rows[0].kind, "TOP_UP");
assert.equal(rows[0].source, "POLAR");
assert.match(String(rows[0].description), /1,000 credits/);

const refunded = mergeInvoiceDisplayRows([], [{ ...tx, status: "REFUNDED" }]);
assert.equal(refunded[0].status, "VOID");

const inv = { id: "inv1", createdAt: new Date("2026-12-27T00:00:00Z"), status: "OPEN", amountCents: 500 };
const merged = mergeInvoiceDisplayRows([inv], [tx]);
assert.deepEqual(merged.map((r) => r.id), ["inv1", "tx1"], "sorted newest first");
console.log("polar invoice display ok");
