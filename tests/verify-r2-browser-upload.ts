import assert from "node:assert";
import fs from "node:fs";
import { browserUploadCorsRule, browserUploadOrigins } from "../src/lib/storage/r2-browser-cors";

const rule = browserUploadCorsRule({} as NodeJS.ProcessEnv);
assert.ok(rule.AllowedOrigins.includes("https://syncbay.app"));
assert.deepEqual(rule.AllowedMethods, ["PUT"]);
assert.ok(rule.AllowedHeaders.includes("x-amz-checksum-sha256"));
assert.ok(rule.AllowedHeaders.includes("x-amz-meta-*"));
// Env extras: exact https origins only, no wildcards/paths.
const origins = browserUploadOrigins({ R2_BROWSER_UPLOAD_ORIGINS: "https://preview.example.com,https://*.evil.com,https://x.com/path" } as any);
assert.ok(origins.includes("https://preview.example.com"));
assert.ok(!origins.some((o) => o.includes("*") || o.includes("/path")));

const read = (p: string) => fs.readFileSync(p, "utf8");
assert.ok(read("next.config.ts").includes("https://*.r2.cloudflarestorage.com"), "CSP connect-src allows R2 endpoint");
assert.ok(read("src/lib/database/restore.ts").includes("ensureBrowserUploadCors"), "restore mint ensures bucket CORS");
assert.ok(read("src/lib/prebuilt-tarball.ts").includes("ensureBrowserUploadCors"), "tarball mint ensures bucket CORS");
const ui = read("src/components/services/tarball-upload.tsx");
assert.ok(ui.includes("createTarballUpload") && ui.includes("deployment.trigger"), "tarball UI uploads then deploys");
assert.ok(read("src/app/dashboard/services/[id]/page.tsx").includes("<TarballUpload"), "service page hosts tarball route");
console.log("verify-r2-browser-upload: ok");
