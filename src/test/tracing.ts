import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";

/**
 * Registers a real (in-memory) OpenTelemetry SDK for a test file, so tests assert on the spans
 * the code actually produces, parent/child links included. Call `dispose()` in `afterAll`.
 */
export function installTestTracing() {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  const contextManager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contextManager);
  trace.setGlobalTracerProvider(provider);

  return {
    /** Finished spans, oldest first. */
    spans: (): ReadableSpan[] => exporter.getFinishedSpans(),
    spansNamed: (name: string | RegExp): ReadableSpan[] =>
      exporter
        .getFinishedSpans()
        .filter((span) => (typeof name === "string" ? span.name === name : name.test(span.name))),
    reset: () => exporter.reset(),
    dispose: async () => {
      await provider.shutdown();
      trace.disable();
      context.disable();
      contextManager.disable();
    },
  };
}

export function parentSpanId(span: ReadableSpan): string | undefined {
  return span.parentSpanContext?.spanId;
}
