import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { DeleteAccountState } from "@/app/account/actions";

import { DeleteAccountForm } from "./delete-account-form";

describe("DeleteAccountForm", () => {
  it("asks for the phrase, and posts exactly what was typed", async () => {
    const action = vi.fn(
      async (_state: DeleteAccountState, form: FormData): Promise<DeleteAccountState> => {
        void form;
        return { error: null };
      },
    );
    render(<DeleteAccountForm action={action} />);

    expect(screen.getByText("delete my account", { selector: "strong" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/To confirm, type/), {
      target: { value: "delete my account" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0]![1].get("confirmation")).toBe("delete my account");
  });

  it("shows the server's refusal as an alert tied to the field", async () => {
    const action = vi.fn(async (): Promise<DeleteAccountState> => ({
      error: "Type the confirmation phrase exactly as shown to delete your account.",
    }));
    render(<DeleteAccountForm action={action} />);

    fireEvent.change(screen.getByLabelText(/To confirm, type/), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/confirmation phrase/);
    const input = screen.getByLabelText(/To confirm, type/);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", alert.id);
  });

  it("does not autofill or spell-check the confirmation", () => {
    render(<DeleteAccountForm action={vi.fn(async () => ({ error: null }))} />);
    const input = screen.getByLabelText(/To confirm, type/);
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("spellcheck", "false");
    expect(input).toBeRequired();
  });
});
