// @vitest-environment node
import { after } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getPrisma } from "@/lib/db";
import { getEvaluatorFor, getShadowFor } from "@/lib/feedback/factory";
import { runFeedbackJobs } from "@/lib/feedback/worker";
import { MAX_QUESTIONS } from "@/lib/practice/limits";

import { kickFeedbackWorker } from "./feedback-worker";

vi.mock(import("next/server"), async (importOriginal) => ({
  ...(await importOriginal()),
  after: vi.fn(),
}));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(() => "prisma" as never),
}));
vi.mock("@/lib/feedback/worker", () => ({ runFeedbackJobs: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

/** The callback handed to `after`, run as Next.js would once the response is sent. */
async function runScheduled() {
  const callback = vi.mocked(after).mock.lastCall![0] as () => Promise<void>;
  await callback();
}

describe("kickFeedbackWorker", () => {
  it("schedules the session's jobs to run after the response, not during it", async () => {
    kickFeedbackWorker("session-1");
    expect(after).toHaveBeenCalledOnce();
    expect(runFeedbackJobs).not.toHaveBeenCalled();

    await runScheduled();
    expect(runFeedbackJobs).toHaveBeenCalledExactlyOnceWith("prisma", {
      sessionId: "session-1",
      evaluatorFor: getEvaluatorFor,
      shadowFor: getShadowFor,
      maxJobs: MAX_QUESTIONS,
    });
    expect(getPrisma).toHaveBeenCalled();
  });

  it("logs a worker failure instead of throwing after the response", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(runFeedbackJobs).mockRejectedValueOnce(new Error("database is down"));

    kickFeedbackWorker("session-2");
    await expect(runScheduled()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledOnce();
    expect(JSON.parse(String(error.mock.calls[0]![0]))).toMatchObject({
      level: "error",
      message: "Feedback worker for session failed",
      sessionId: "session-2",
      error: { message: "database is down" },
    });
  });
});
