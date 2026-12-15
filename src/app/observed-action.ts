import { headers } from "next/headers";

import { isNextControlFlowError } from "@/lib/observability/control-flow";
import { requestIdFrom, runWithRequestContext } from "@/lib/observability/context";
import { logger } from "@/lib/observability/logger";
import { withSpan } from "@/lib/observability/tracing";

const log = logger.child({ component: "server-action" });

/** The request's headers, or none outside a request scope (unit tests, scripts). */
async function incomingHeaders() {
  try {
    return await headers();
  } catch {
    return undefined;
  }
}

/**
 * Runs a server action's body in a request context and a span named `action <name>`, and logs
 * its outcome and duration. Redirects (which Next.js implements as throws) pass through
 * without being counted as failures.
 *
 * Kept in `src/app` because it reads the incoming request's headers through Next.js; the
 * pieces it composes live in `src/lib/observability` and know nothing about the framework.
 * Arguments are never logged: they hold answer text.
 */
export async function observeAction<T>(name: string, run: () => Promise<T>): Promise<T> {
  const requestId = requestIdFrom(await incomingHeaders());
  return runWithRequestContext(requestId, () =>
    withSpan(
      `action ${name}`,
      { "lattice.action": name, "lattice.request_id": requestId },
      async () => {
        const started = performance.now();
        const durationMs = () => Math.round(performance.now() - started);
        try {
          const result = await run();
          log.info("action completed", { action: name, durationMs: durationMs() });
          return result;
        } catch (error) {
          if (isNextControlFlowError(error)) {
            log.info("action completed", {
              action: name,
              durationMs: durationMs(),
              redirected: true,
            });
          } else {
            log.error("action failed", { action: name, durationMs: durationMs(), error });
          }
          throw error;
        }
      },
      { isExpected: isNextControlFlowError },
    ),
  );
}
