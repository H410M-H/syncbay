import { readFileSync } from "node:fs";
import assert from "node:assert";

const css = readFileSync("src/app/globals.css", "utf8");
const page = readFileSync("src/app/dashboard/projects/[id]/page.tsx", "utf8");

// Root cause: overflow-wrap:anywhere on mobile cards broke words into
// vertical letters inside squeezed table columns.
assert.ok(!css.includes("overflow-wrap: anywhere"), "no overflow-wrap:anywhere");
assert.ok(css.includes("overflow-wrap: break-word"), "break-word wrapping");
// Status pills never wrap.
assert.ok(/\.badge \{[^}]*white-space: nowrap/.test(css), "badge nowrap");
// Wide tables scroll in wrapper instead of squeezing.
assert.ok(css.includes(".table-wrapper > table { min-width: 680px; }"), "table min-width scroll");
// Deployment History stacks as cards on mobile with labels.
assert.ok(css.includes("table.deployment-history thead { display: none; }"), "history thead hidden mobile");
assert.ok(css.includes("content: attr(data-label)"), "history cell labels");
assert.ok(page.includes('<table className="deployment-history">'), "history table class");
for (const label of ["Service", "Commit / Trigger", "Status", "Created", "Actions"]) {
  assert.ok(page.includes(`data-label="${label}"`), `data-label ${label}`);
}
console.log("responsive tables ok");
