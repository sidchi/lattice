import { REQUEST_ID_HEADER, requestIdFrom, runWithRequestContext } from "./context";
import { logger } from "./logger";
import { withSpan } from "./tracing";

const log = logger.child({ component: "http" });

type RouteHandler<Args extends unknown[]> = (req: Request, ...args: Args) => Promise<Response>;

/**
 * Wraps a route handler: assigns the request ID (or adopts the caller's), runs the handler in
 * a server span, logs one line per request, and echoes `x-request-id` on the response so a
 * support ticket can quote it. An exception is logged, recorded on the span and rethrown, so
 * Next.js still renders its 500.
 *
 * `route` is the route template (`/api/cron/feedback-jobs`), never the concrete URL, to keep
 * span names low cardinality.
 */
export function observeRoute<Args extends unknown[]>(
  route: string,
  handler: RouteHandler<Args>,
): RouteHandler<Args> {
  return (req, ...args) => {
    const requestId = requestIdFrom(req.headers);
    return runWithRequestContext(requestId, () =>
      withSpan(
        `${req.method} ${route}`,
        { "http.request.method": req.method, "http.route": route, "lattice.request_id": requestId },
        async (span) => {
          const started = performance.now();
          try {
            const response = await handler(req, ...args);
            span.setAttribute("http.response.status_code", response.status);
            response.headers.set(REQUEST_ID_HEADER, requestId);
            log.info("request completed", {
              method: req.method,
              route,
              status: response.status,
              durationMs: Math.round(performance.now() - started),
            });
            return response;
          } catch (error) {
            log.error("request failed", {
              method: req.method,
              route,
              durationMs: Math.round(performance.now() - started),
              error,
            });
            throw error;
          }
        },
      ),
    );
  };
}
