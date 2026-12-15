/**
 * Next.js implements `redirect()` and `notFound()` by throwing. Those are control flow, not
 * failures, so tracing and logging must not report them as errors. The documented marker is
 * the error's `digest`; the message is checked too because unit tests stub `redirect()` with
 * a plain `Error("NEXT_REDIRECT:…")`.
 */
export function isNextControlFlowError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { digest, message } = error as { digest?: unknown; message?: unknown };
  const marker = typeof digest === "string" ? digest : message;
  return (
    typeof marker === "string" &&
    (marker.startsWith("NEXT_REDIRECT") ||
      marker === "NEXT_NOT_FOUND" ||
      marker.startsWith("NEXT_HTTP_ERROR_FALLBACK"))
  );
}
