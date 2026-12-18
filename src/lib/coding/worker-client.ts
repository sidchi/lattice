import type { ExampleResult, RunReport, RunRequest, RunStatus } from "./execute";

/** Messages the worker posts back, in order: `started`/`example` per example, then `done`. */
export type WorkerMessage =
  | { type: "started"; name: string }
  | { type: "example"; result: ExampleResult }
  | { type: "done"; status: Exclude<RunStatus, "timeout">; message?: string };

/** The slice of `Worker` this client uses, so tests can substitute a fake. */
export interface WorkerLike {
  onmessage: ((event: { data: WorkerMessage }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  postMessage(request: RunRequest): void;
  terminate(): void;
}

/** Wall-clock budget for one run of all examples. */
export const DEFAULT_RUN_TIMEOUT_MS = 5_000;

/** A fresh worker per run: no state leaks between runs, and a hung one is simply discarded. */
export function createSandboxWorker(): WorkerLike {
  return new Worker(new URL("./sandbox.worker.ts", import.meta.url)) as unknown as WorkerLike;
}

export type RunOptions = {
  timeoutMs?: number;
  createWorker?: () => WorkerLike;
};

/**
 * Runs `request` in a throwaway Web Worker and resolves with a report; it never rejects.
 * If the examples do not all finish within `timeoutMs` the worker is terminated, which is the
 * only way to stop synchronous code such as `while (true) {}`. The report then keeps the
 * results that did arrive, fails the example that was running and leaves the rest unrun.
 */
export function runInWorker(
  request: RunRequest,
  { timeoutMs = DEFAULT_RUN_TIMEOUT_MS, createWorker = createSandboxWorker }: RunOptions = {},
): Promise<RunReport> {
  return new Promise((resolve) => {
    const results: ExampleResult[] = [];
    let running: string | null = null;
    let worker: WorkerLike | null = null;
    let settled = false;

    const finish = (report: RunReport) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker?.terminate();
      resolve(report);
    };

    const timer = setTimeout(() => {
      const seconds = Math.round(timeoutMs / 100) / 10;
      finish({
        status: "timeout",
        message: `Stopped after ${seconds}s. Check for an infinite loop or a promise that never resolves.`,
        results:
          running === null
            ? [...results]
            : [
                ...results,
                { name: running, passed: false, error: `Did not finish within ${seconds}s.` },
              ],
      });
    }, timeoutMs);

    try {
      worker = createWorker();
    } catch (error) {
      finish({
        status: "crashed",
        message: error instanceof Error ? error.message : "Could not start the runner.",
        results: [],
      });
      return;
    }

    worker.onmessage = ({ data }) => {
      if (settled) return;
      if (data.type === "started") running = data.name;
      else if (data.type === "example") {
        results.push(data.result);
        running = null;
      } else {
        finish({ status: data.status, message: data.message, results: [...results] });
      }
    };
    worker.onerror = (event) =>
      finish({
        status: "crashed",
        message: event.message || "The runner stopped unexpectedly.",
        results: [...results],
      });
    worker.postMessage(request);
  });
}
