import { readFileSync } from "node:fs";
import assert from "node:assert";
const svc = readFileSync("src/app/dashboard/services/[id]/page.tsx", "utf8");
assert(svc.includes('href="#prebuilt-tarball"'), "service header links to tarball card");
assert(svc.includes("<TarballUpload"), "tarball card rendered unconditionally");
const admin = readFileSync("src/app/admin/workspaces/[id]/page.tsx", "utf8");
assert(admin.includes("disabled={!canRedeploy || s.isPaused || !latest}"), "redeploy always visible, disabled with reason");
assert(admin.includes("Your staff role cannot redeploy services"), "permission reason shown");
console.log("ui-visibility ok");
