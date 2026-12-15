export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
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
