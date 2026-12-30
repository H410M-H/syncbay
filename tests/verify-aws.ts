/** Offline integration checks: S3 command adapter + native Redis TCP protocol + ALB trust boundary. */
import assert from "node:assert/strict";
import net from "node:net";
import { S3Client, CreateBucketCommand } from "@aws-sdk/client-s3";
import { describeBucket, isStorageConfigured, provisionBucket, readStorageConfig, generatePresignedUrl } from "../src/lib/storage-provider";
import { getL2Store } from "../src/lib/edge/service-registry";
import { platformRedis } from "../src/lib/cache/redis";
import { readUpstashActivity, recordServiceRequest } from "../src/lib/scale/activity";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";
import { clientIpFrom, enforceWaf, flushWafHits } from "../src/lib/edge/waf";
import { geoHeaders } from "../src/lib/edge/geo-headers";
import { GET } from "../src/app/api/healthz/route";

const saved = { ...process.env };
const sockets = new Set<net.Socket>();
// Deliberately tiny Redis fixture, not a replacement implementation: exercise ioredis on TCP.
const data = new Map<string, string>();
const seen: string[][] = [];
const server = net.createServer(socket => {
  sockets.add(socket); socket.on("close", () => sockets.delete(socket));
  let pending = Buffer.alloc(0);
  socket.on("data", chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length) {
      const head = pending.indexOf("\r\n"); if (head < 0) return;
      const count = Number(pending.subarray(1, head));
      let offset = head + 2; const parts: string[] = [];
      for (let i = 0; i < count; i++) {
        const end = pending.indexOf("\r\n", offset); if (end < 0) return;
        const length = Number(pending.subarray(offset + 1, end));
        if (pending.length < end + 2 + length + 2) return;
        parts.push(pending.subarray(end + 2, end + 2 + length).toString());
        offset = end + 2 + length + 2;
      }
      pending = pending.subarray(offset); seen.push(parts);
      const [cmd, ...args] = parts;
      const bulk = (s: string | null) => s === null ? "$-1\r\n" : `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
      switch (cmd.toLowerCase()) {
        case "info": socket.write(bulk("loading:0\r\n")); break;
        case "mget": socket.write(`*${args.length}\r\n` + args.map(k => bulk(data.get(k) ?? null)).join("")); break;
        case "set": data.set(args[0], args[1]); socket.write("+OK\r\n"); break;
        case "eval": {
          const key = args[2]; const n = Number(data.get(key) || "0") + 1;
          data.set(key, String(n)); socket.write(`:${n}\r\n`); break;
        }
        case "del": data.delete(args[0]); socket.write(":1\r\n"); break;
        default: socket.write("+OK\r\n");
      }
    }
  });
});
async function main() {
try {
  assert.throws(() => readStorageConfig({ STORAGE_PROVIDER: "invalid" }), /must be/);
  assert.throws(() => readStorageConfig({ STORAGE_PROVIDER: "s3" }), /AWS_REGION/);
  const config = readStorageConfig({ STORAGE_PROVIDER: "s3", AWS_REGION: "ap-southeast-2", CLOUDFLARE_ACCOUNT_ID: "legacy", R2_ACCESS_KEY_ID: "unused" });
  assert.equal(isStorageConfigured({ config }), true, "S3 uses role credentials, not R2 keys");
  assert.equal(describeBucket({ name: "test", projectId: "project123456" }, config).region, "ap-southeast-2");
  const commands: CreateBucketCommand[] = [];
  const s3 = { send: async (command: CreateBucketCommand) => { commands.push(command); return {}; } } as unknown as S3Client;
  const r2Api = { createBucket: async () => { throw new Error("S3 must not call Cloudflare"); } } as never;
  await provisionBucket({ name: "test", projectId: "project123456" }, { config, s3, r2Api });
  assert.equal(commands[0].input.CreateBucketConfiguration?.LocationConstraint, "ap-southeast-2");
  await provisionBucket({ name: "east", projectId: "project123456" }, { config: { ...config, region: "us-east-1" }, s3 });
  assert.equal(commands[1].input.CreateBucketConfiguration, undefined);
  // Default AWS provider chain reads these test-only credentials (no R2 credential reuse).
  process.env.AWS_ACCESS_KEY_ID = "AWS_TEST_ONLY";
  process.env.AWS_SECRET_ACCESS_KEY = "aws-test-secret-not-a-real-key";
  process.env.STORAGE_PROVIDER = "s3"; process.env.AWS_REGION = "ap-southeast-2";
  const signed = new URL(await generatePresignedUrl("sb-bkt-test-example", "hello.txt", "get"));
  assert.match(signed.hostname, /^s3\.ap-southeast-2\.amazonaws\.com$/);
  assert.match(signed.searchParams.get("X-Amz-Credential")!, /^AWS_TEST_ONLY\/.*\/ap-southeast-2\/s3\/aws4_request$/);
  process.env.INGRESS_PROVIDER = "alb";
  assert.equal(clientIpFrom(new Headers({ "x-forwarded-for": "fake, 203.0.113.5", "cf-connecting-ip": "spoofed", "x-real-ip": "spoofed" })), "203.0.113.5");
  process.env.VERCEL = "1";
  delete process.env.INGRESS_PROVIDER;
  assert.equal(
    clientIpFrom(new Headers({
      "x-vercel-forwarded-for": "198.51.100.7, 10.0.0.1",
      "cf-connecting-ip": "spoofed",
      "x-real-ip": "also-spoofed",
    })),
    "198.51.100.7"
  );
  assert.deepEqual(
    geoHeaders(new Headers({
      "x-vercel-ip-country": "BR",
      "x-vercel-ip-city": "S%C3%A3o%20Paulo",
      "x-vercel-ip-latitude": "-23.5505",
      "x-vercel-ip-longitude": "-46.6333",
      "cf-ipcountry": "US",
      "cf-ipcity": "Cloudflare City",
    })),
    { country: "BR", city: "São Paulo", latitude: -23.5505, longitude: -46.6333 }
  );
  // A copied-over INGRESS_PROVIDER=alb must not override Vercel IP handling.
  process.env.INGRESS_PROVIDER = "alb";
  assert.equal(
    clientIpFrom(new Headers({
      "x-vercel-forwarded-for": "198.51.100.7, 10.0.0.1",
      "x-forwarded-for": "fake, 203.0.113.5",
    })),
    "198.51.100.7",
    "Vercel client IP wins over copied INGRESS_PROVIDER=alb"
  );
  delete process.env.INGRESS_PROVIDER;
  delete process.env.VERCEL;
  assert.deepEqual(
    geoHeaders(new Headers({ "cf-ipcountry": "US", "cf-ipcity": "New%20York" })),
    { country: "US", city: "New York", latitude: undefined, longitude: undefined }
  );
  assert.equal(GET().status, 200);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  process.env.PLATFORM_REDIS_URL = `redis://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  delete process.env.DATABASE_URL;
  const store = getL2Store(); assert.equal(store.kind, "redis");
  const entry = { hostname: "aws-production.syncbay.app", status: "ACTIVE", targetPort: 10001, updatedAt: Date.now() };
  await store.set(entry.hostname, entry);
  assert.deepEqual(await store.get(entry.hostname), entry);
  await recordServiceRequest(entry.hostname, 12345);
  assert.equal(await readUpstashActivity([entry.hostname]), 12345);
  await store.delete(entry.hostname); assert.equal(await store.get(entry.hostname), null);
  assert.ok(seen.some(([cmd, , , ex]) => cmd === "set" && ex === "EX"), "route and activity entries expire");
  const globals = globalThis as unknown as { prisma?: unknown };
  globals.prisma = {
    domain: { findFirst: async () => ({ serviceId: "aws-test" }) },
    wafRule: { findMany: async () => [{ id: "aws-rate", type: "RATE_LIMIT", value: "*", rateLimitRpm: 1, enabled: true }], update: async () => ({}) },
    canaryConfig: { findUnique: async () => null },
  };
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  const request = new NextRequest("https://aws-production.syncbay.app/path", { headers: { "x-forwarded-for": "203.0.113.10" } });
  assert.equal(await enforceWaf(request, entry.hostname), null);
  assert.equal((await enforceWaf(request, entry.hostname))?.status, 429);
  assert.ok(seen.some(([cmd]) => cmd === "eval"), "WAF uses atomic Redis script");
  await flushWafHits();
  process.env.PLATFORM_REDIS_URL = "redis://127.0.0.1:1";
  assert.equal(await enforceWaf(request, entry.hostname), null, "Redis outage uses memory counter");
  assert.equal((await enforceWaf(request, entry.hostname))?.status, 429);
  await flushWafHits();
  delete process.env.DATABASE_URL;
  process.env.INGRESS_PROVIDER = "alb";
  const spoof = await proxy(new NextRequest("http://localhost/", { headers: { host: "localhost", "x-forwarded-host": entry.hostname } }));
  assert.equal(spoof.headers.get("x-middleware-rewrite"), null, "ALB mode ignores visitor forwarded host");
  delete process.env.INGRESS_PROVIDER;
  process.env.VERCEL = "1";
  const vercelSpoof = await proxy(new NextRequest("http://localhost/", { headers: { host: "localhost", "x-forwarded-host": entry.hostname } }));
  assert.equal(vercelSpoof.headers.get("x-middleware-rewrite"), null, "Vercel mode ignores visitor forwarded host");
  delete process.env.VERCEL;
  platformRedis()?.disconnect();
  console.log("AWS adapter checks passed (S3 commands/signing, native Redis routing/activity, WAF including outage fallback, ALB identity/host spoofing, health). No live AWS calls.");
} finally {
  platformRedis()?.disconnect();
  for (const socket of sockets) socket.destroy();
  server.close();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
}

}
main().catch(error => { console.error(error); process.exitCode = 1; });
