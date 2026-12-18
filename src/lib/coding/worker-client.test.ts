// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeExamples, type RunRequest } from "./execute";
import { runInWorker, type WorkerLike, type WorkerMessage } from "./worker-client";

const request: RunRequest = {
  code: "function f(n) { return n; }",
  functionName: "f",
  examples: [
    { name: "a", args: [1], expected: 1 },
    { name: "b", args: [2], expected: 2 },
  ],
};

/** A worker the test drives by hand. */
class FakeWorker implements WorkerLike {
  onmessage: WorkerLike["onmessage"] = null;
  onerror: WorkerLike["onerror"] = null;
  terminated = false;
  received: RunRequest[] = [];
  postMessage(message: RunRequest) {
    this.received.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  emit(data: WorkerMessage) {
    this.onmessage?.({ data });
  }
}

/** A worker that runs the real engine in-process, the way sandbox.worker.ts does. */
class InProcessWorker extends FakeWorker {
  override postMessage(message: RunRequest) {
    void executeExamples(message, {
      onStart: (name) => this.emit({ type: "started", name }),
      onResult: (result) => this.emit({ type: "example", result }),
    }).then((outcome) => this.emit({ type: "done", ...outcome }));
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("runInWorker", () => {
  it("sends the request and resolves with the worker's results", async () => {
    const worker = new FakeWorker();
    const promise = runInWorker(request, { createWorker: () => worker });
    expect(worker.received).toEqual([request]);

    worker.emit({ type: "started", name: "a" });
    worker.emit({ type: "example", result: { name: "a", passed: true, actual: "1" } });
    worker.emit({ type: "started", name: "b" });
    worker.emit({ type: "example", result: { name: "b", passed: false, actual: "9" } });
    worker.emit({ type: "done", status: "completed" });

    await expect(promise).resolves.toEqual({
      status: "completed",
      message: undefined,
      results: [
        { name: "a", passed: true, actual: "1" },
        { name: "b", passed: false, actual: "9" },
      ],
    });
    expect(worker.terminated).toBe(true);
  });

  it("works end to end with the real engine", async () => {
    vi.useRealTimers();
    const report = await runInWorker(request, { createWorker: () => new InProcessWorker() });
    expect(report.status).toBe("completed");
    expect(report.results.map((result) => result.passed)).toEqual([true, true]);
  });

  it("kills a worker that never finishes and blames the example that was running", async () => {
    const worker = new FakeWorker();
    const promise = runInWorker(request, { createWorker: () => worker, timeoutMs: 5_000 });
    worker.emit({ type: "started", name: "a" });
    worker.emit({ type: "example", result: { name: "a", passed: true, actual: "1" } });
    worker.emit({ type: "started", name: "b" }); // `b` never reports back: an infinite loop.

    await vi.advanceTimersByTimeAsync(5_000);
    const report = await promise;

    expect(worker.terminated).toBe(true);
    expect(report.status).toBe("timeout");
    expect(report.message).toMatch(/5s/);
    expect(report.results).toEqual([
      { name: "a", passed: true, actual: "1" },
      { name: "b", passed: false, error: "Did not finish within 5s." },
    ]);
  });

  it("times out without blaming an example when none had started", async () => {
    const worker = new FakeWorker();
    const promise = runInWorker(request, { createWorker: () => worker, timeoutMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toMatchObject({ status: "timeout", results: [] });
  });

  it("ignores anything the worker says after the run settled", async () => {
    const worker = new FakeWorker();
    const promise = runInWorker(request, { createWorker: () => worker, timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    const report = await promise;
    worker.emit({ type: "example", result: { name: "a", passed: true } });
    worker.emit({ type: "done", status: "completed" });
    expect(report.status).toBe("timeout");
    expect(report.results).toEqual([]);
  });

  it("does not time out a run that finished in time", async () => {
    const worker = new FakeWorker();
    const promise = runInWorker(request, { createWorker: () => worker, timeoutMs: 1_000 });
    worker.emit({ type: "done", status: "compile_error", message: "SyntaxError: nope" });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(promise).resolves.toEqual({
      status: "compile_error",
      message: "SyntaxError: nope",
      results: [],
    });
  });

  it("reports a worker error as crashed, keeping the results so far", async () => {
    const worker = new FakeWorker();
    const promise = runInWorker(request, { createWorker: () => worker });
    worker.emit({ type: "example", result: { name: "a", passed: true } });
    worker.onerror?.({ message: "Script error" });
    await expect(promise).resolves.toEqual({
      status: "crashed",
      message: "Script error",
      results: [{ name: "a", passed: true }],
    });
    expect(worker.terminated).toBe(true);
  });

  it("reports a worker that cannot start as crashed", async () => {
    const promise = runInWorker(request, {
      createWorker: () => {
        throw new Error("Workers are disabled");
      },
    });
    await expect(promise).resolves.toEqual({
      status: "crashed",
      message: "Workers are disabled",
      results: [],
    });
  });
});
