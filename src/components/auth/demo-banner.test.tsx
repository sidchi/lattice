import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getSignInMethods } from "@/auth";

import { DemoBanner, formatTimeLeft } from "./demo-banner";

vi.mock("@/auth", () => ({ getSignInMethods: vi.fn() }));

const NOW = new Date("2026-11-29T12:00:00.000Z");
const inMinutes = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe("formatTimeLeft", () => {
  it.each([
    [0.5, "in under a minute"],
    [-5, "in under a minute"],
    [1, "in 1 minute"],
    [59, "in 59 minutes"],
    [60, "in 1 hour"],
    [23 * 60 + 59, "in 23 hours"],
  ])("formats %s minutes as %s", (minutes, expected) => {
    expect(formatTimeLeft(inMinutes(minutes), NOW)).toBe(expected);
  });
});

describe("DemoBanner", () => {
  beforeEach(() => {
    vi.mocked(getSignInMethods).mockReturnValue({ google: true, demo: true });
  });

  it("renders nothing for real users without reading the auth config", () => {
    const { container } = render(<DemoBanner expiresAt={null} />);
    expect(container).toBeEmptyDOMElement();
    expect(getSignInMethods).not.toHaveBeenCalled();
  });

  it("tells a demo user when their data is deleted and how to keep it", () => {
    render(<DemoBanner expiresAt={inMinutes(24 * 60)} now={NOW} />);
    const banner = screen.getByRole("complementary", { name: "Demo account" });
    expect(banner).toHaveTextContent(/deleted in 24 hours/);
    expect(banner).toHaveTextContent(/offline keyword heuristic/);
    expect(screen.getByRole("link", { name: "Sign in with Google" })).toHaveAttribute(
      "href",
      "/signin",
    );
  });

  it("omits the sign-in link when Google is not configured", () => {
    vi.mocked(getSignInMethods).mockReturnValue({ google: false, demo: true });
    render(<DemoBanner expiresAt={inMinutes(90)} now={NOW} />);
    expect(screen.getByRole("complementary")).toHaveTextContent(/deleted in 1 hour/);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
