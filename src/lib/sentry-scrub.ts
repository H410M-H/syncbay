import type { ErrorEvent } from "@sentry/nextjs";

const SENSITIVE = /(password|passwd|secret|token|authorization|cookie|api[-_]?key|dsn|database_url|private|credential|session)/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function scrubString(value: string): string {
  return value
    .replace(EMAIL, "[email]")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[redacted]")
    .replace(/([?&](?:token|secret|key|password|code)=)[^&\s]+/gi, "$1[redacted]");
}

function scrubValue(value: unknown, key = ""): unknown {
  if (SENSITIVE.test(key)) return "[redacted]";
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map((item) => scrubValue(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubValue(v, k)]),
    );
  }
  return value;
}

/** Remove PII/secrets before any event leaves Syncbay. Exported for tests. */
export function scrubSentryEvent(event: ErrorEvent): ErrorEvent {
  const scrubbed = scrubValue(event) as ErrorEvent;
  delete scrubbed.user;
  if (scrubbed.request) {
    delete scrubbed.request.cookies;
    delete scrubbed.request.data;
    if (scrubbed.request.headers) {
      for (const key of Object.keys(scrubbed.request.headers)) {
        if (SENSITIVE.test(key)) delete scrubbed.request.headers[key];
      }
    }
  }
  return scrubbed;
}

export function sentryOptions(dsn: string | undefined) {
  return {
    dsn: dsn || undefined,
    enabled: Boolean(dsn),
    environment: process.env.NODE_ENV,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: scrubSentryEvent,
  };
}
