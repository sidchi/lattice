import { type Attributes, type Span, SpanStatusCode, trace } from "@opentelemetry/api";

/**
 * Thin helpers over the OpenTelemetry API. The API is a no-op until an SDK is registered
 * (src/instrumentation.ts does that when `OTEL_EXPORTER_OTLP_ENDPOINT` is set), so none of
 * this costs anything, or needs a collector, in development and tests.
 */

export const TRACER_NAME = "lattice";

export function getTracer() {
  return trace.getTracer(TRACER_NAME);
}

/**
 * Runs `fn` inside a new span that is the active span for everything it awaits. Exceptions
 * are recorded on the span and rethrown; the span always ends. Attributes must be low
 * cardinality and free of user content (ids and sizes, never answer text).
 *
 * `isExpected` marks thrown values that are control flow rather than failures (Next.js
 * `redirect()` throws): they are rethrown untouched and the span stays unset, not an error.
 */
export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
  { isExpected = () => false }: { isExpected?: (error: unknown) => boolean } = {},
): Promise<T> {
  return getTracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      if (isExpected(error)) throw error;
      span.recordException(error instanceof Error ? error : new Error(String(error)));
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message.slice(0, 200) : undefined,
      });
      throw error;
    } finally {
      span.end();
    }
  });
}
