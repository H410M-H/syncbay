/**
 * Download/verify/extract a Next standalone tarball. Files/dirs only; fail closed.
 *
 * Everything streams: the download lands in a temp file while its sha256 is
 * computed incrementally, and extraction pipes that file through gunzip into
 * an incremental tar reader that writes each entry to disk as it arrives.
 * The previous implementation buffered the whole gzip, concatenated a second
 * copy, and gunzipSync'd the whole tar in the daemon process — a 55 MiB
 * artifact (152 MiB uncompressed) blew past the runner container's 192 MiB
 * memory cap, the kernel OOM-killed the daemon mid-deploy, and every retry
 * died the same way ("Runner restarted during the build").
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

export interface PrebuiltTarball {
  url: string;
  sha256: string;
  sizeBytes: number;
  commitSha?: string;
  nodeMajor?: number;
  arch?: string;
}

export function validateTarballInput(t: any): PrebuiltTarball {
  if (!t || typeof t.url !== "string" || !/^https:\/\//.test(t.url)) throw new Error("prebuilt tarball url must be https");
  if (!/^[0-9a-f]{64}$/.test(String(t.sha256 || ""))) throw new Error("prebuilt tarball sha256 invalid");
  const sizeBytes = Number(t.sizeBytes);
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 512 * 1024 * 1024) throw new Error("prebuilt tarball size invalid");
  const nodeMajor = t.nodeMajor === undefined ? 22 : Number(t.nodeMajor);
  if (![18, 20, 22, 24].includes(nodeMajor)) throw new Error("nodeMajor invalid");
  const arch = t.arch || "amd64";
  if (!["amd64", "arm64"].includes(arch)) throw new Error("arch invalid");
  return { url: t.url, sha256: t.sha256, sizeBytes, commitSha: t.commitSha, nodeMajor, arch };
}

const str = (b: Buffer, o: number, n: number) => b.subarray(o, o + n).toString("utf8").replace(/\0.*$/s, "").trim();
const oct = (b: Buffer, o: number, n: number) => {
  const s = str(b, o, n);
  return s ? parseInt(s, 8) : 0;
};

interface ExtractOptions {
  maxFiles?: number;
  maxUncompressed?: number;
}

/**
 * Incremental tar reader over a gunzip stream. Holds at most one stream chunk
 * plus a 512-byte header; file bodies are written through, never buffered.
 */
class TarStreamReader {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private ended = false;
  private readonly iterator: AsyncIterator<Buffer>;
  /** Raw tar bytes consumed (headers + bodies + padding), for the zip-bomb cap. */
  rawBytes = 0;

  constructor(source: Readable) {
    this.iterator = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }

  private async fill(min: number): Promise<void> {
    while (this.buffered < min && !this.ended) {
      const { value, done } = await this.iterator.next();
      if (done) {
        this.ended = true;
        break;
      }
      const buf = Buffer.isBuffer(value) ? value : Buffer.from(value as any);
      if (buf.length) {
        this.chunks.push(buf);
        this.buffered += buf.length;
      }
    }
  }

  /** Exactly `n` bytes, or null at clean EOF before any byte; throws on a partial block. */
  async readExact(n: number): Promise<Buffer | null> {
    await this.fill(n);
    if (this.buffered === 0) return null;
    if (this.buffered < n) throw new Error("tarball truncated entry");
    return this.take(n);
  }

  private take(n: number): Buffer {
    const parts: Buffer[] = [];
    let need = n;
    while (need > 0) {
      const head = this.chunks[0];
      if (head.length <= need) {
        parts.push(head);
        this.chunks.shift();
        this.buffered -= head.length;
        need -= head.length;
      } else {
        parts.push(head.subarray(0, need));
        this.chunks[0] = head.subarray(need);
        this.buffered -= need;
        need = 0;
      }
    }
    this.rawBytes += n;
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, n);
  }

  /** Streams `n` bytes into `sink` (or discards them when sink is null). */
  async pipeExact(n: number, sink: fs.WriteStream | null): Promise<void> {
    let remaining = n;
    while (remaining > 0) {
      await this.fill(1);
      if (this.buffered === 0) throw new Error("tarball truncated entry");
      const piece = this.take(Math.min(remaining, this.buffered));
      remaining -= piece.length;
      if (sink && !sink.write(piece)) {
        await new Promise<void>((resolve) => sink.once("drain", resolve));
      }
    }
  }
}

async function extractTarStream(gzSource: Readable, dest: string, opts: ExtractOptions = {}) {
  const maxFiles = opts.maxFiles ?? 50000;
  const maxUncompressed = opts.maxUncompressed ?? 2 * 1024 * 1024 * 1024;
  // Raw tar stream cap: file bodies plus header/padding overhead allowance.
  const maxRawBytes = maxUncompressed + 128 * 1024 * 1024;

  await fsp.mkdir(dest, { recursive: true });
  const root = path.resolve(dest);
  let files = 0;
  let total = 0;
  const seen = new Set<string>();

  const gunzip = createGunzip();
  const source = gzSource.pipe(gunzip);
  const reader = new TarStreamReader(source);

  try {
    for (;;) {
      const header = await reader.readExact(512);
      if (!header || header.every((x) => x === 0)) break;
      if (reader.rawBytes > maxRawBytes) throw new Error("tarball file/uncompressed cap exceeded");

      const name = str(header, 0, 100);
      const prefix = str(header, 345, 155);
      const full = prefix ? `${prefix}/${name}` : name;
      const size = oct(header, 124, 12);
      const type = String.fromCharCode(header[156] || 48);
      if (!Number.isFinite(size) || size < 0) throw new Error("tarball truncated entry");
      const padded = Math.ceil(size / 512) * 512;

      if (!full || full.startsWith("/") || full.includes("\\") || full.split("/").includes("..")) {
        throw new Error(`tarball traversal entry rejected: ${full}`);
      }
      if (type === "1" || type === "2") throw new Error(`tarball link entry rejected: ${full}`);
      if (type !== "0" && type !== "\0" && type !== "5") throw new Error(`tarball special entry rejected: ${full} type ${type}`);
      const target = path.resolve(root, full);
      if (target !== root && !target.startsWith(root + path.sep)) throw new Error("tarball escapes destination");

      if (type === "5") {
        await fsp.mkdir(target, { recursive: true });
        await reader.pipeExact(padded, null);
        continue;
      }

      files++;
      total += size;
      if (files > maxFiles || total > maxUncompressed) throw new Error("tarball file/uncompressed cap exceeded");
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const sink = fs.createWriteStream(target, { mode: 0o644 });
      try {
        await reader.pipeExact(size, sink);
        await new Promise<void>((resolve, reject) => {
          sink.once("error", reject);
          sink.end(() => resolve());
        });
      } catch (err) {
        sink.destroy();
        throw err;
      }
      await reader.pipeExact(padded - size, null);
      seen.add(full.replace(/^\.\//, ""));
    }
  } catch (err: any) {
    source.destroy();
    if (err instanceof Error && /^tarball /.test(err.message)) throw err;
    throw new Error("tarball gunzip failed or uncompressed size cap exceeded");
  }

  for (const req of ["server.js", ".next/static", "public"]) {
    if (![...seen].some((p) => p === req || p.startsWith(req + "/"))) throw new Error(`standalone tarball missing ${req}`);
  }
  return { files, totalBytes: total };
}

export async function extractStandaloneTarball(gz: Buffer, dest: string, opts: ExtractOptions = {}) {
  return extractTarStream(Readable.from([gz]), dest, opts);
}

export async function downloadAndExtract(t: PrebuiltTarball, dest: string, log: (s: string) => void) {
  const v = validateTarballInput(t);
  // Control-plane presigned https URL, sha256+size verified before extraction (validateTarballInput).
  const res = await fetch(v.url, { signal: AbortSignal.timeout(10 * 60_000) }); // codeql[js/request-forgery]
  if (!res.ok || !res.body) throw new Error(`tarball download failed HTTP ${res.status}`);

  // Stream to a temp file, hashing as bytes arrive: the artifact is verified
  // before a single entry is extracted, and neither the gzip nor the tar is
  // ever held in daemon memory.
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "syncbay-tarball-"));
  const tmpFile = path.join(tmpDir, "artifact.tar.gz");
  try {
    const hash = createHash("sha256");
    let received = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        if (received > v.sizeBytes) return cb(new Error("tarball exceeds declared size"));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as any), meter, fs.createWriteStream(tmpFile, { mode: 0o600 }));
    if (received !== v.sizeBytes) throw new Error("tarball size mismatch");
    const digest = hash.digest("hex");
    if (digest !== v.sha256) throw new Error("tarball sha256 mismatch");
    log(`[tarball] verified sha256=${digest} bytes=${received} commit=${v.commitSha || "unknown"}`);
    return await extractTarStream(fs.createReadStream(tmpFile), dest);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => null);
  }
}
