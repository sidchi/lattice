// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getRequestContext } from "@/lib/observability/context";
import { installTestTracing } from "@/test/tracing";

const headers = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ headers }));

import { observeAction } from "./observed-action";

const tracing = installTestTracing();
afterAll(() => tracing.dispose());
beforeEach(() => {
  tracing.reset();
  headers.mockResolvedValue(new Headers());
});

describe("observeAction", () => {
  it("returns the result inside a request context and an `action` span", async () => {
    headers.mockResolvedValue(new Headers({ "x-request-id": "browser-req-0001" }));
    let requestId: string | undefined;

    const result = await observeAction("savePractice", async () => {
      requestId = getRequestContext()?.requestId;
      return { ok: true };
    });

    expect(result).toEqual({ ok: true });
    expect(requestId).toBe("browser-req-0001");
    expect(tracing.spans()[0]).toMatchObject({
      name: "action savePractice",
      attributes: { "lattice.action": "savePractice" },
    });
  });

  it("works outside a request scope, where reading headers throws", async () => {
    headers.mockRejectedValue(new Error("headers() was called outside a request scope"));
    await expect(observeAction("x", async () => 1)).resolves.toBe(1);
  });

  it("rethrows a redirect without logging or recording it as a failure", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/practice/abc;307;",
    });

    await expect(
      observeAction("startPractice", async () => {
        throw redirect;
      }),
    ).rejects.toBe(redirect);

    expect(error).not.toHaveBeenCalled();
    expect(tracing.spans()[0]!.status.code).toBe(0);
  });

  it("logs, records and rethrows a real failure, without the action's arguments", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      observeAction("submitPractice", async () => {
        throw new Error("database is down");
      }),
    ).rejects.toThrow("database is down");

    expect(JSON.parse(String(error.mock.calls[0]![0]))).toMatchObject({
      message: "action failed",
      action: "submitPractice",
      error: { message: "database is down" },
    });
    expect(tracing.spans()[0]!.status.code).toBe(2);
  });
});
