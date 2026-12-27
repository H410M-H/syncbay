export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("../sentry.server.config");
  if (process.env.NEXT_RUNTIME === "edge") await import("../sentry.edge.config");
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Trust the runner's self-signed cert (RUNNER_CA_CERT = base64 PEM).
    // Must run before any HTTPS connection so NODE_EXTRA_CA_CERTS is seen by tls.createSecureContext().
    const runnerCertB64 = process.env.RUNNER_CA_CERT?.trim();
    if (runnerCertB64) {
      try {
        const { writeFileSync } = await import("node:fs");
        const { join } = await import("node:path");
        const certPath = join("/tmp", "syncbay-runner-ca.pem");
        writeFileSync(certPath, Buffer.from(runnerCertB64, "base64"));
        process.env.NODE_EXTRA_CA_CERTS = certPath;
      } catch (err) {
        console.warn("[runner-tls] Could not install runner CA cert:", err instanceof Error ? err.message : String(err));
      }
    }

    // On Vercel there is no default collector: without an explicit endpoint,
    // tracing stays off instead of exporting to the AWS/localhost defaults
    // below. Off Vercel (Amplify, local) those defaults are retained.
    if (process.env.VERCEL && !process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return;

    const { NodeSDK } = await import("@opentelemetry/sdk-node");
    const {
      OTLPTraceExporter,
    } = await import("@opentelemetry/exporter-trace-otlp-http");
    const {
      getNodeAutoInstrumentations,
    } = await import("@opentelemetry/auto-instrumentations-node");
    const { resourceFromAttributes } = await import(
      "@opentelemetry/resources"
    );
    const {
      ATTR_SERVICE_NAME,
      ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
    } = await import("@opentelemetry/semantic-conventions");
    const {
      SimpleSpanProcessor,
      BatchSpanProcessor,
    } = await import("@opentelemetry/sdk-trace-node");

    const isProduction = process.env.NODE_ENV === "production";
    const otlpEndpoint =
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||
      (isProduction
        ? "https://xray.ap-southeast-2.amazonaws.com/v1/traces"
        : "http://localhost:4318");

    const exporter = new OTLPTraceExporter({ url: otlpEndpoint });

    const sdk = new NodeSDK({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: "syncbay",
        [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: isProduction
          ? "production"
          : "development",
      }),
      spanProcessors: [
        isProduction
          ? new BatchSpanProcessor(exporter)
          : new SimpleSpanProcessor(exporter),
      ],
      instrumentations: [
        getNodeAutoInstrumentations({
          "@opentelemetry/instrumentation-http": { enabled: true },
          "@opentelemetry/instrumentation-undici": { enabled: true },
          "@opentelemetry/instrumentation-pg": { enabled: true },
          "@opentelemetry/instrumentation-dns": { enabled: false },
          "@opentelemetry/instrumentation-net": { enabled: false },
        }),
      ],
    });

    sdk.start();
  }
}

import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";
import { flushSentry } from "@/lib/sentry-flush";

// captureRequestError only queues the event; on Vercel the function can
// freeze once the error response is sent, dropping it before transport.
// Flush inside after() so delivery completes before the instance freezes.
export const onRequestError: typeof Sentry.captureRequestError = (...args) => {
  Sentry.captureRequestError(...args);
  try {
    after(async () => {
      await flushSentry(2_000, 2);
    });
  } catch {
    // Outside a request scope after() throws; flush inline best-effort.
    void flushSentry(2_000, 1);
  }
};
