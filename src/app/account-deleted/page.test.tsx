import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import AccountDeletedPage from "./page";

describe("AccountDeletedPage", () => {
  it("confirms the deletion and links home, with no sign-in needed", () => {
    render(<AccountDeletedPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Your account was deleted" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to the home page" })).toHaveAttribute(
      "href",
      "/",
    );
  });
});
