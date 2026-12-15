// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { installTestTracing, parentSpanId } from "@/test/tracing";

import { getRequestContext } from "./context";
import { observeRoute } from "./http";

const tracing = installTestTracing();
afterAll(() => tracing.dispose());
beforeEach(() => tracing.reset());

const request = (headers: Record<string, string> = {}, method = "GET") =>
  new Request("http://localhost/api/thing?secret=1", { method, headers });

describe("observeRoute", () => {
  it("passes arguments through and echoes a generated request id", async () => {
    const handler = vi.fn(async (_req: Request, extra: { id: string }) =>
      Response.json({ id: extra.id }),
    );
    const response = await observeRoute("/api/thing", handler)(request(), { id: "7" });

    expect(await response.json()).toEqual({ id: "7" });
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("adopts the caller's request id for the handler's context, span and response", async () => {
    let seen: string | undefined;
    const response = await observeRoute("/api/thing", async () => {
      seen = getRequestContext()?.requestId;
      return new Response("ok");
    })(request({ "x-request-id": "lb-trace-00042" }));

    expect(seen).toBe("lb-trace-00042");
    expect(response.headers.get("x-request-id")).toBe("lb-trace-00042");
    expect(tracing.spans()[0]!.attributes["lattice.request_id"]).toBe("lb-trace-00042");
  });

  it("names the span after the route template, not the URL, and records the status", async () => {
    await observeRoute("/api/thing", async () => new Response("no", { status: 404 }))(request());
    const [span] = tracing.spans();
    expect(span).toMatchObject({
      name: "GET /api/thing",
      attributes: {
        "http.request.method": "GET",
        "http.route": "/api/thing",
        "http.response.status_code": 404,
      },
    });
  });

  it("makes spans started by the handler children of the request span", async () => {
    const { withSpan } = await import("./tracing");
    await observeRoute("/api/thing", async () => {
      await withSpan("child", {}, async () => undefined);
      return new Response("ok");
    })(request());
    const child = tracing.spansNamed("child")[0]!;
    const root = tracing.spansNamed("GET /api/thing")[0]!;
    expect(parentSpanId(child)).toBe(root.spanContext().spanId);
  });

  it("logs one completion line with the route and status, never the query string", async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    vi.resetModules();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { observeRoute: fresh } = await import("./http");

    await fresh(
      "/api/thing",
      async () => new Response("ok", { status: 202 }),
    )(request({ "x-request-id": "lb-trace-00042" }));

    expect(log).toHaveBeenCalledOnce();
    const line = String(log.mock.calls[0]![0]);
    expect(JSON.parse(line)).toMatchObject({
      level: "info",
      message: "request completed",
      component: "http",
      method: "GET",
      route: "/api/thing",
      status: 202,
      requestId: "lb-trace-00042",
    });
    expect(line).not.toContain("secret=1");
  });

  it("logs, records and rethrows a handler failure", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      observeRoute("/api/thing", async () => {
        throw new Error("db down");
      })(request()),
    ).rejects.toThrow("db down");

    expect(error).toHaveBeenCalledOnce();
    expect(JSON.parse(String(error.mock.calls[0]![0]))).toMatchObject({
      level: "error",
      message: "request failed",
      route: "/api/thing",
      error: { message: "db down" },
    });
    expect(tracing.spans()[0]!.status.code).toBe(2);
  });
});
