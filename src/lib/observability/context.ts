import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/**
 * Per-request context, carried through async calls so deep code (the feedback worker, the
 * database event hook) can log with the request ID without every function taking a parameter.
 */
export type RequestContext = {
  /** Correlates every log line and span of one request (the `x-request-id` header). */
  requestId: string;
  /** Database queries run so far in this request; see {@link countQuery}. */
  queryCount: number;
};

const storage = new AsyncLocalStorage<RequestContext>();

export const REQUEST_ID_HEADER = "x-request-id";

/** Inbound IDs are echoed into logs, so accept only short, boring ones. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** The caller's request ID when it is well-formed (a load balancer's, say), else a fresh UUID. */
export function requestIdFrom(
  headers: { get(name: string): string | null } | undefined,
  generate: () => string = randomUUID,
): string {
  const inbound = headers?.get(REQUEST_ID_HEADER) ?? null;
  return inbound !== null && SAFE_REQUEST_ID.test(inbound) ? inbound : generate();
}

export function runWithRequestContext<T>(requestId: string, fn: () => T): T {
  return storage.run({ requestId, queryCount: 0 }, fn);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Counts one database query against the current request, if there is one. */
export function countQuery(): void {
  const context = storage.getStore();
  if (context) context.queryCount += 1;
}
