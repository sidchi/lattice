"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { observeAction } from "@/app/observed-action";
import { requireUser } from "@/auth";
import { ACCOUNT_DELETED_PATH, ACCOUNT_PATH, isDeletionConfirmed } from "@/lib/account/paths";
import { deleteAccount } from "@/lib/account/delete";
import { clearSessionCookies } from "@/lib/account/session-cookies";
import { getPrisma } from "@/lib/db";
import { logger } from "@/lib/observability/logger";

const log = logger.child({ component: "account" });

export type DeleteAccountState = { error: string | null };

/**
 * Permanently deletes the signed-in user's account and everything it owns. Like every server
 * action this is a public POST endpoint, so it re-checks the session itself and only ever
 * acts on the caller's own id: there is no user id in the form to tamper with.
 *
 * The typed confirmation guards against an accidental click, not against an attacker (anyone
 * who can submit this form is already signed in as the user).
 */
export async function deleteAccountAction(
  _previous: DeleteAccountState,
  form: FormData,
): Promise<DeleteAccountState> {
  return observeAction("deleteAccount", async () => {
    const user = await requireUser(ACCOUNT_PATH);
    if (!isDeletionConfirmed(form.get("confirmation"))) {
      return { error: "Type the confirmation phrase exactly as shown to delete your account." };
    }

    const deletion = await deleteAccount(getPrisma(), user.id);
    // No counts are logged against an identity: the log line carries sizes only, never the email or id.
    log.info("account deleted", { alreadyGone: deletion === null, ...deletion?.removed });

    clearSessionCookies(await cookies());
    redirect(ACCOUNT_DELETED_PATH);
  });
}
