"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import type { DeleteAccountState } from "@/app/account/actions";
import { DELETE_CONFIRMATION_PHRASE } from "@/lib/account/paths";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current disabled:cursor-wait disabled:opacity-60"
    >
      {pending ? "Deleting…" : "Delete my account"}
    </button>
  );
}

/**
 * The destructive form. The action is injected so the component is tested without Next.js;
 * `account/page.tsx` passes the real server action.
 */
export function DeleteAccountForm({
  action,
}: {
  action: (state: DeleteAccountState, form: FormData) => Promise<DeleteAccountState>;
}) {
  const [state, formAction] = useActionState(action, { error: null });
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <label htmlFor="delete-confirmation" className="text-sm">
        To confirm, type <strong>{DELETE_CONFIRMATION_PHRASE}</strong>
      </label>
      <input
        id="delete-confirmation"
        name="confirmation"
        type="text"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        required
        aria-describedby={state.error ? "delete-error" : undefined}
        aria-invalid={state.error ? true : undefined}
        className="border-border bg-background max-w-sm rounded-md border px-3 py-2 text-sm"
      />
      {state.error ? (
        <p id="delete-error" role="alert" className="text-sm text-red-700 dark:text-red-400">
          {state.error}
        </p>
      ) : null}
      <div>
        <Submit />
      </div>
    </form>
  );
}
