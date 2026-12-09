"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** Poll interval while feedback is pending; doubles after each failed poll, up to the cap. */
export const POLL_INTERVAL_MS = 1_500;
export const MAX_POLL_INTERVAL_MS = 15_000;

type Progress = { pending: number; answers: { answerId: string; state: string }[] };

/** What changed between polls, as far as the page is concerned. */
function signature(progress: Progress): string {
  return progress.answers.map((answer) => `${answer.answerId}:${answer.state}`).join(",");
}

export function pendingMessage(pending: number): string {
  if (pending === 0) return "Feedback is ready.";
  return pending === 1
    ? "Generating feedback for 1 answer…"
    : `Generating feedback for ${pending} answers…`;
}

/**
 * Shown on the review page while feedback jobs are pending. Polls the session's progress
 * endpoint and refreshes the server-rendered page whenever an answer's state changes, so
 * finished feedback appears without a reload; it stops once nothing is pending (the refreshed
 * page then no longer renders it). A failed poll backs off instead of hammering the server;
 * a 401 or 404 (signed out, session gone) stops polling for good.
 *
 * Without JavaScript the page still works: the status text says what is happening and a
 * reload shows the result.
 */
export function FeedbackProgress({ sessionId, initial }: { sessionId: string; initial: Progress }) {
  const router = useRouter();
  const [pending, setPending] = useState(initial.pending);
  const last = useRef(signature(initial));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = POLL_INTERVAL_MS;
    const controller = new AbortController();

    const poll = async () => {
      try {
        const response = await fetch(`/practice/${encodeURIComponent(sessionId)}/feedback`, {
          signal: controller.signal,
          cache: "no-store",
          headers: { accept: "application/json" },
        });
        if (response.status === 401 || response.status === 404 || response.redirected) return;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const progress = (await response.json()) as Progress;
        delay = POLL_INTERVAL_MS;
        setPending(progress.pending);
        const next = signature(progress);
        if (next !== last.current) {
          last.current = next;
          router.refresh();
        }
        if (progress.pending === 0) return;
      } catch {
        if (controller.signal.aborted) return;
        delay = Math.min(delay * 2, MAX_POLL_INTERVAL_MS);
      }
      timer = setTimeout(poll, delay);
    };

    timer = setTimeout(poll, delay);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [sessionId, router]);

  return (
    <p
      role="status"
      className="border-border text-muted flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
    >
      {pending > 0 && (
        <span
          aria-hidden="true"
          className="border-accent inline-block size-3 animate-spin rounded-full border-2 border-t-transparent motion-reduce:animate-none"
        />
      )}
      {pendingMessage(pending)}
    </p>
  );
}
