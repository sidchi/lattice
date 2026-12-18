/// <reference lib="webworker" />
import { executeExamples, type RunRequest } from "./execute";
import type { WorkerMessage } from "./worker-client";

/**
 * Entry point of the runner's Web Worker: the only place the candidate's code executes. A
 * worker has no DOM, cookies or storage and cannot touch the page, and the client terminates
 * it at the time limit, which is what makes an infinite loop survivable.
 */
const scope = self as unknown as DedicatedWorkerGlobalScope;
const send = (message: WorkerMessage) => scope.postMessage(message);

scope.onmessage = async (event: MessageEvent<RunRequest>) => {
  try {
    const outcome = await executeExamples(event.data, {
      onStart: (name) => send({ type: "started", name }),
      onResult: (result) => send({ type: "example", result }),
    });
    send({ type: "done", ...outcome });
  } catch (error) {
    send({
      type: "done",
      status: "crashed",
      message: error instanceof Error ? error.message : "The runner failed.",
    });
  }
};
