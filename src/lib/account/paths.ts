/**
 * Account routes (roadmap item 18). `/account` is protected by middleware. The confirmation page
 * lives outside that prefix on purpose: after deletion the visitor has no session, and a
 * protected path would bounce them to sign-in instead of confirming.
 */
export const ACCOUNT_PATH = "/account";
export const ACCOUNT_EXPORT_PATH = "/account/export";
/** Public confirmation page. */
export const ACCOUNT_DELETED_PATH = "/account-deleted";

/** What the user types to confirm deletion. One fixed phrase, so demo accounts (whose email is not memorable) work too. */
export const DELETE_CONFIRMATION_PHRASE = "delete my account";

/** True when `typed` is the confirmation phrase, ignoring case and surrounding or repeated whitespace. */
export function isDeletionConfirmed(typed: unknown): boolean {
  return (
    typeof typed === "string" &&
    typed.trim().replace(/\s+/g, " ").toLowerCase() === DELETE_CONFIRMATION_PHRASE
  );
}
