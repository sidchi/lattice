/** Routes of the admin area (roadmap item 17). Everything under /admin is protected. */
export const ADMIN_QUESTIONS_PATH = "/admin/questions";
export const ADMIN_NEW_QUESTION_PATH = `${ADMIN_QUESTIONS_PATH}/new`;
export const ADMIN_IMPORT_PATH = `${ADMIN_QUESTIONS_PATH}/import`;
export const ADMIN_EXPORT_PATH = `${ADMIN_QUESTIONS_PATH}/export`;

export function adminQuestionHref(slug: string, saved?: string): string {
  const base = `${ADMIN_QUESTIONS_PATH}/${encodeURIComponent(slug)}`;
  return saved ? `${base}?saved=${encodeURIComponent(saved)}` : base;
}

/** What the editor says after a save, keyed by the `saved` query value. Unknown values say nothing. */
export function savedMessage(value: string | string[] | undefined): string | null {
  switch (Array.isArray(value) ? value[0] : value) {
    case "created":
      return "Question created.";
    case "updated":
      return "Saved. This changed the question, so it is now a new version; earlier answers keep the one they were asked.";
    case "unchanged":
      return "Saved. Nothing a candidate sees changed, so the version stays the same.";
    default:
      return null;
  }
}
