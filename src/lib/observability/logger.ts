import { trace } from "@opentelemetry/api";

import { getRequestContext } from "./context";

/**
 * Structured logging: one JSON object per line on stdout/stderr, which Vercel, Datadog,
 * Loki and `jq` all read without a parser config. No dependency, because the surface we need
 * is small:
 *
 * - **Levels** (`LOG_LEVEL`), cheap to skip.
 * - **Correlation**: every line carries the current `requestId` and, inside a span, the
 *   `traceId`/`spanId`, so a log line, a trace and a stored evaluation can be joined.
 * - **Redaction**: values under secret-looking keys never reach the output. Answers and
 *   prompts are user content; callers log their lengths, never their text.
 * - **Errors** are flattened to name, message, stack and cause chain.
 */

export const LOG_LEVELS = ["debug", "info", "warn", "error", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export type LogFields = Record<string, unknown>;

export type LogRecord = {
  level: Exclude<LogLevel, "silent">;
  /** The line to write, already serialized. */
  line: string;
};

export type LogSink = (record: LogRecord) => void;

/** Keys whose values are never logged, matched case-insensitively anywhere in a field name. */
const SECRET_KEY = /(api[-_]?key|authorization|cookie|password|secret|token|credential)/i;
const REDACTED = "[redacted]";
const MAX_DEPTH = 4;
const MAX_STRING = 2_000;

export function serializeError(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error)) return error;
  return {
    name: error.name,
    message: error.message.slice(0, MAX_STRING),
    stack: error.stack?.split("\n").slice(0, 8).join("\n"),
    ...(error.cause !== undefined &&
      depth < 3 && { cause: serializeError(error.cause, depth + 1) }),
  };
}

function sanitize(value: unknown, depth: number): unknown {
  if (value instanceof Error) return sanitize(serializeError(value), depth);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (typeof value === "bigint") return value.toString();
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitize(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      SECRET_KEY.test(key) ? REDACTED : sanitize(child, depth + 1),
    ]),
  );
}

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** A logger that adds `bindings` to every line, e.g. `{ component: "feedback.worker" }`. */
  child(bindings: LogFields): Logger;
}

export type LoggerOptions = {
  level?: LogLevel;
  sink?: LogSink;
  clock?: () => Date;
  bindings?: LogFields;
};

const consoleSink: LogSink = ({ level, line }) => {
  // Stderr for warnings and errors so platforms that split streams classify them correctly.
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  // console.log, not process.stdout: it also works on the Edge runtime and in Vercel's log capture.
  // eslint-disable-next-line no-console
  else console.log(line);
};

export function createLogger({
  level = "info",
  sink = consoleSink,
  clock = () => new Date(),
  bindings = {},
}: LoggerOptions = {}): Logger {
  const write = (severity: Exclude<LogLevel, "silent">, message: string, fields?: LogFields) => {
    if (RANK[severity] < RANK[level]) return;
    const requestId = getRequestContext()?.requestId;
    const span = trace.getActiveSpan()?.spanContext();
    const record = sanitize({ ...bindings, ...fields }, 0) as LogFields;
    // Reserved keys win over caller fields so a stray `level:` field cannot corrupt the line.
    const entry = {
      ...record,
      time: clock().toISOString(),
      level: severity,
      message,
      ...(requestId && { requestId }),
      ...(span && { traceId: span.traceId, spanId: span.spanId }),
    };
    sink({ level: severity, line: JSON.stringify(entry) });
  };

  return {
    debug: (message, fields) => write("debug", message, fields),
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
    child: (extra) => createLogger({ level, sink, clock, bindings: { ...bindings, ...extra } }),
  };
}

/** The configured level: `LOG_LEVEL`, else `warn` under test (quiet) and `info` elsewhere. */
export function resolveLogLevel(env: { LOG_LEVEL?: string; NODE_ENV?: string }): LogLevel {
  const requested = env.LOG_LEVEL?.toLowerCase();
  if (requested && (LOG_LEVELS as readonly string[]).includes(requested)) {
    return requested as LogLevel;
  }
  return env.NODE_ENV === "test" ? "warn" : "info";
}

/** The process-wide logger. Prefer `logger.child({ component })` in each module. */
export const logger: Logger = createLogger({ level: resolveLogLevel(process.env) });
