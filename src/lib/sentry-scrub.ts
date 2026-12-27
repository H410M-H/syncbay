import type { ErrorEvent } from "@sentry/nextjs";

// `forwarded` covers the RFC 7239 Forwarded header (for=<client IP>) and
// X-Forwarded-*; `proxied[-_]?for` covers Vercel's X-Vercel-Proxied-For, and
// the `(^|[-_])ip($|[-_])` arm covers X-Vercel-Ip-* geo headers plus bare
// `ip`/`Ip`/`ip_address` keys anywhere (extra, contexts, breadcrumbs).
// `geo`/`latitude`/`longitude` strip location, and `server[-_]?name`/
// `hostname` strip the function-instance host. Client IPs and geo are PII
// and must not reach Sentry even with sendDefaultPii off — Sentry would
// otherwise also enrich the event with geo derived from the IP.
const SENSITIVE =
  /(password|passwd|secret|token|authorization|cookie|api[-_]?key|dsn|database_url|private|credential|session|forwarded|proxied[-_]?for|real[-_]?ip|client[-_]?ip|connecting[-_]?ip|remote[-_]?addr|ip[-_]?address|(^|[-_])ip($|[-_])|(^|[-_])geo($|[-_])|geolocation|latitude|longitude|server[-_]?name|host[-_]?name)/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function scrubString(value: string): string {
  return value
    .replace(EMAIL, "[email]")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[redacted]")
    .replace(/([?&](?:token|secret|key|password|code)=)[^&\s]+/gi, "$1[redacted]")
    // Forwarded / X-Vercel-Proxied-For / X-Vercel-Ip-* / ip / server_name
    // values quoted inside a message or extra.
    .replace(
      /((?:x-vercel-proxied-for|x-vercel-ip-[a-z-]+|(?:x-)?forwarded(?:-for)?|ip(?:[-_]?address)?|server[-_]?name|hostname)\s*[:=]\s*)[^\s;,\]]+/gi,
      "$1[redacted]",
    )
    .replace(/(\bfor=)"?[^";,\s]+/gi, "$1[redacted]");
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
  // user carries ip_address + geo; server_name is the function-instance host.
  delete scrubbed.user;
  delete scrubbed.server_name;
  // Defensive: non-standard top-level ip/geo if a caller attaches them.
  const extra = scrubbed as unknown as Record<string, unknown>;
  delete extra.ip_address;
  delete extra.geo;
  if (scrubbed.request) {
    delete scrubbed.request.cookies;
    delete scrubbed.request.data;
    // CGI-style env can carry REMOTE_ADDR / SERVER_NAME.
    delete scrubbed.request.env;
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
