/**
 * Host resource snapshot for `/health`: RAM, swap, the Node build heap cap,
 * build concurrency and the BuildKit builder limits, so the control plane
 * (and an operator reading /health directly) can see why a micro runner
 * queues builds instead of guessing. Cheap by design: os counters plus one
 * small /proc/meminfo read, cached for 5 s; no docker calls.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import { builderCaps, builderName } from "./buildx-builder.ts";

export interface RunnerResourceSnapshot {
  ramTotalMb: number;
  ramFreeMb: number;
  ramUsedMb: number;
  /** Null where swap cannot be read (non-Linux); 0 means the host has no swap. */
  swapTotalMb: number | null;
  swapFreeMb: number | null;
  swapUsedMb: number | null;
  cpus: number;
  load1: number;
  /** Node heap cap for framework builds (MB); 0 = uncapped on this host. */
  heapCapMb: number;
  concurrency: { limit: number; active: number; waiting: number };
  builder: {
    name: string;
    capsEnabled: boolean;
    memoryMb: number | null;
    memorySwapMb: number | null;
    cpuLimit: number | null;
    maxParallelism: number | null;
    fingerprint: string | null;
  };
}

/** Swap totals from /proc/meminfo text; nulls when the fields are absent. */
export function parseMeminfoSwap(text: string): { swapTotalMb: number | null; swapFreeMb: number | null } {
  const field = (name: string): number | null => {
    const match = text.match(new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, "m"));
    return match ? Math.round(Number(match[1]) / 1024) : null;
  };
  return { swapTotalMb: field("SwapTotal"), swapFreeMb: field("SwapFree") };
}

let meminfoCache: { at: number; text: string } | null = null;
function readMeminfo(): string {
  const now = Date.now();
  if (meminfoCache && now - meminfoCache.at < 5_000) return meminfoCache.text;
  let text = "";
  try {
    text = fs.readFileSync("/proc/meminfo", "utf8");
  } catch {
    text = "";
  }
  meminfoCache = { at: now, text };
  return text;
}

export function hostResources(
  input: {
    heapCapMb: number;
    concurrency: { limit: number; active: number; waiting: number };
    env?: NodeJS.ProcessEnv;
    totalMemBytes?: number;
    freeMemBytes?: number;
    cpus?: number;
    load1?: number;
    meminfoText?: string;
  }
): RunnerResourceSnapshot {
  const env = input.env ?? process.env;
  const totalMemBytes = input.totalMemBytes ?? os.totalmem();
  const freeMemBytes = input.freeMemBytes ?? os.freemem();
  const cpus = Math.max(1, Math.floor(input.cpus ?? os.cpus().length) || 1);
  const ramTotalMb = Math.round(totalMemBytes / 1024 ** 2);
  const ramFreeMb = Math.round(freeMemBytes / 1024 ** 2);
  const { swapTotalMb, swapFreeMb } = parseMeminfoSwap(input.meminfoText ?? readMeminfo());
  const caps = builderCaps(env, { totalMemBytes, cpus });
  return {
    ramTotalMb,
    ramFreeMb,
    ramUsedMb: Math.max(0, ramTotalMb - ramFreeMb),
    swapTotalMb,
    swapFreeMb,
    swapUsedMb: swapTotalMb !== null && swapFreeMb !== null ? Math.max(0, swapTotalMb - swapFreeMb) : null,
    cpus,
    load1: Math.round((input.load1 ?? os.loadavg()[0] ?? 0) * 100) / 100,
    heapCapMb: Math.max(0, Math.floor(input.heapCapMb) || 0),
    concurrency: {
      limit: Math.max(1, Math.floor(input.concurrency.limit) || 1),
      active: Math.max(0, Math.floor(input.concurrency.active) || 0),
      waiting: Math.max(0, Math.floor(input.concurrency.waiting) || 0),
    },
    builder: {
      name: builderName(env),
      capsEnabled: caps.enabled,
      memoryMb: caps.enabled ? caps.memoryMb : null,
      memorySwapMb: caps.enabled ? caps.memorySwapMb : null,
      cpuLimit: caps.enabled ? caps.cpuLimit : null,
      maxParallelism: caps.enabled ? caps.maxParallelism : null,
      fingerprint: caps.enabled ? caps.fingerprint : null,
    },
  };
}
