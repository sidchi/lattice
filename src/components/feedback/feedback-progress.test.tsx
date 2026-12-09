import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FeedbackProgress,
  MAX_POLL_INTERVAL_MS,
  pendingMessage,
  POLL_INTERVAL_MS,
} from "./feedback-progress";

const refresh = vi.fn();
// Stable, like the real router: the poll loop is keyed on it.
const router = { refresh };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

type Answer = { answerId: string; state: string };
const progress = (...answers: Answer[]) => ({
  pending: answers.filter((a) => ["queued", "running", "retrying"].includes(a.state)).length,
  answers,
});
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, ...init });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Advances past one poll interval and lets the poll's promises settle. */
async function tick(ms = POLL_INTERVAL_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("pendingMessage", () => {
  it("counts answers", () => {
    expect(pendingMessage(1)).toBe("Generating feedback for 1 answer…");
    expect(pendingMessage(3)).toBe("Generating feedback for 3 answers…");
    expect(pendingMessage(0)).toBe("Feedback is ready.");
  });
});

describe("FeedbackProgress", () => {
  const initial = progress(
    { answerId: "a1", state: "queued" },
    { answerId: "a2", state: "queued" },
  );

  it("announces progress politely and polls the session's endpoint", async () => {
    fetchMock.mockResolvedValue(json(initial));
    render(<FeedbackProgress sessionId="s 1" initial={initial} />);

    expect(screen.getByRole("status")).toHaveTextContent("Generating feedback for 2 answers…");
    expect(fetchMock).not.toHaveBeenCalled();

    await tick();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]![0]).toBe("/practice/s%201/feedback");
    // Nothing changed, so the page is left alone.
    expect(refresh).not.toHaveBeenCalled();

    await tick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refreshes the page when an answer's state changes, and stops when nothing is pending", async () => {
    fetchMock
      .mockResolvedValueOnce(
        json(progress({ answerId: "a1", state: "done" }, { answerId: "a2", state: "running" })),
      )
      .mockResolvedValueOnce(
        json(progress({ answerId: "a1", state: "done" }, { answerId: "a2", state: "done" })),
      );
    render(<FeedbackProgress sessionId="s1" initial={initial} />);

    await tick();
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("Generating feedback for 1 answer…");

    await tick();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status")).toHaveTextContent("Feedback is ready.");

    await tick(10 * MAX_POLL_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("backs off after failed polls, then recovers", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValueOnce(new Response("oops", { status: 503 }))
      .mockResolvedValue(json(initial));
    render(<FeedbackProgress sessionId="s1" initial={initial} />);

    await tick(); // fails: next poll in 2x
    await tick(POLL_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await tick(POLL_INTERVAL_MS); // second poll, 503: next in 4x
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await tick(3 * POLL_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await tick(POLL_INTERVAL_MS); // third poll succeeds: back to the base interval
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await tick(POLL_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([401, 404])("stops polling for good on %i", async (status) => {
    fetchMock.mockResolvedValue(json({ error: "x" }, { status }));
    render(<FeedbackProgress sessionId="s1" initial={initial} />);
    await tick();
    await tick(10 * MAX_POLL_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stops polling when unmounted", async () => {
    fetchMock.mockResolvedValue(json(initial));
    const { unmount } = render(<FeedbackProgress sessionId="s1" initial={initial} />);
    unmount();
    await tick(10 * MAX_POLL_INTERVAL_MS);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
