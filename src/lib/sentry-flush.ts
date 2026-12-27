import * as Sentry from "@sentry/nextjs";

type FlushFn = (timeoutMs: number) => PromiseLike<boolean>;

/**
 * Flush Sentry's event queue, retrying once on timeout.
 *
 * `Sentry.flush()` resolves `false` when events are still queued at the
 * timeout — on Vercel the function can freeze right after the response,
 * silently dropping those events. Callers must check the result instead
 * of assuming capture implies delivery (observed 2026-12-27: test events
 * returned an event id but never appeared in Sentry).
 */
export async function flushSentry(
  timeoutMs = 10_000,
  attempts = 2,
  flush: FlushFn = (ms) => Sentry.flush(ms),
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      if (await flush(timeoutMs)) return true;
    } catch {
      // Transport error — fall through to the retry / false result.
    }
  }
  return false;
}
