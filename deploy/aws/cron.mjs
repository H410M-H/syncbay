import { setTimeout as sleep } from "node:timers/promises";

const origin = process.env.CRON_ORIGIN;
const secret = process.env.CRON_SECRET;
if (!origin || !secret) throw new Error("CRON_ORIGIN and CRON_SECRET are required");
// One worker ECS service; independent loops do not overlap the same route in this process.
// Restarts/timeouts may leave server work in flight; handlers must retain DB idempotency.
// Do not run this worker alongside Vercel crons against the same production DB.
let stopping = false;
const abort = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { stopping = true; abort.abort(); });
async function loop(path, period) {
  while (!stopping) {
    const started = Date.now();
    try {
      const response = await fetch(new URL(path, origin), {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(290_000)]),
      });
      // Do not print response bodies (may contain infrastructure details).
      console.log(JSON.stringify({ path, status: response.status }));
      if (!response.ok) throw new Error(`Cron HTTP ${response.status}`);
      const result = await response.json();
      if (JSON.stringify(result).includes('"error":')) console.error(JSON.stringify({ path, error: "Cron reported a subtask error; inspect service logs" }));
    } catch {
      if (!stopping) console.error(JSON.stringify({ path, error: "Cron request failed" }));
    }
    await sleep(Math.max(1000, period - (Date.now() - started)), undefined, { signal: abort.signal }).catch(() => {});
  }
}
await Promise.all([loop("/api/cron/tick", 60_000), loop("/api/cron/sweep", 900_000)]);
