import { type Context, context } from "@opentelemetry/api";

import type { PrismaClient } from "@/generated/prisma/client";

import { countQuery } from "./context";
import { logger } from "./logger";
import { getTracer } from "./tracing";

const log = logger.child({ component: "db" });

/** Queries slower than this are logged at `warn`. */
export const SLOW_QUERY_MS = 500;

/** The fields of Prisma's `query` log event this module uses. */
export type QueryEvent = {
  timestamp: Date;
  query: string;
  duration: number;
  target?: string;
};

/**
 * Turns one Prisma `query` event into a finished span, a request query count and, when slow,
 * a warning. The event arrives after the query has run, so the span is created with explicit
 * start and end times rather than wrapped around the call.
 *
 * What is recorded is the SQL text with its `?`/`$n` placeholders, never the parameter values,
 * which hold user content.
 */
export function recordQuery(event: QueryEvent, parent: Context = context.active()): void {
  countQuery();
  const operation = /^\s*(\w+)/.exec(event.query)?.[1]?.toUpperCase() ?? "QUERY";
  const end = event.timestamp.getTime();
  const span = getTracer().startSpan(
    `db ${operation}`,
    {
      startTime: end - event.duration,
      attributes: {
        "db.system": "prisma",
        "db.operation.name": operation,
        "db.query.text": event.query,
      },
    },
    parent,
  );
  span.end(end);
  if (event.duration >= SLOW_QUERY_MS) {
    log.warn("slow query", {
      durationMs: event.duration,
      operation,
      query: event.query.slice(0, 300),
    });
  }
}

/** Prisma client `log` option that makes the client emit `query` events for {@link observeQueries}. */
export const QUERY_EVENT_LOG = [{ emit: "event", level: "query" }] as const;

/**
 * Subscribes {@link recordQuery} to a client created with {@link QUERY_EVENT_LOG}. A plain
 * event hook rather than `$extends`, so the client keeps its `PrismaClient` type everywhere
 * it is passed around.
 */
export function observeQueries(client: PrismaClient): PrismaClient {
  (client as unknown as { $on(event: "query", cb: (e: QueryEvent) => void): void }).$on(
    "query",
    (event) => recordQuery(event),
  );
  return client;
}
