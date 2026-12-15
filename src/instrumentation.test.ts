// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const registerOTel = vi.hoisted(() => vi.fn());
vi.mock("@vercel/otel", () => ({ registerOTel }));

import { register } from "./instrumentation";

beforeEach(() => {
  registerOTel.mockClear();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
});

describe("register", () => {
  it("does nothing without an OTLP endpoint, so dev and tests need no collector", async () => {
    await register();
    expect(registerOTel).not.toHaveBeenCalled();
  });

  it("registers the SDK under the lattice service name when an endpoint is set", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://otel.example.com");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "abc1234");
    await register();
    expect(registerOTel).toHaveBeenCalledWith({
      serviceName: "lattice",
      attributes: { "service.version": "abc1234" },
    });
  });

  it("honors OTEL_SERVICE_NAME and falls back to a dev version", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://otel.example.com");
    vi.stubEnv("OTEL_SERVICE_NAME", "lattice-staging");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    await register();
    expect(registerOTel).toHaveBeenCalledWith({
      serviceName: "lattice-staging",
      attributes: { "service.version": "dev" },
    });
  });

  it("skips the Edge runtime, which cannot run the Node SDK", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://otel.example.com");
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(registerOTel).not.toHaveBeenCalled();
  });
});
