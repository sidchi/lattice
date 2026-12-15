/**
 * Next.js calls `register()` once when a server instance starts. When an OTLP endpoint is
 * configured it registers an OpenTelemetry SDK through `@vercel/otel`, which also turns on
 * Next.js's own spans (route rendering, `fetch`) and exports everything over OTLP/HTTP.
 * Without one, the OpenTelemetry API stays a no-op: development and tests need no collector.
 *
 * Standard variables apply (`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`,
 * `OTEL_SERVICE_NAME`, `OTEL_TRACES_SAMPLER`); see docs/observability.md.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "edge" || !process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return;
  const { registerOTel } = await import("@vercel/otel");
  registerOTel({
    serviceName: process.env.OTEL_SERVICE_NAME || "lattice",
    attributes: { "service.version": process.env.VERCEL_GIT_COMMIT_SHA || "dev" },
  });
}
