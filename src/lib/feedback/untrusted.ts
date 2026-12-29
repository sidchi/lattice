import { createHash } from "node:crypto";

/**
 * Handling of text that a candidate controls and a model will read. Three independent layers,
 * so that a gap in one does not open the prompt:
 *
 * 1. {@link stripInvisible}: the model must not read what a human reviewer cannot see.
 * 2. {@link neutralizeTags}: text that looks like one of our delimiters is visibly defused.
 * 3. {@link fence}: the real delimiters carry an id derived from the content they wrap, so
 *    content cannot contain its own closing delimiter.
 *
 * None of this stops a model from *obeying* plain English inside the block. That is what the
 * system prompt asks it not to do, and what `npm run eval:injection` measures.
 */

export const ANSWER_TAG = "candidate_answer";
export const EXECUTION_TAG = "execution_evidence";

/**
 * Characters that render as nothing (or reorder what is rendered):
 *
 * - U+E0000–E007F, the "tag" block: an invisible copy of ASCII that models can often read.
 * - U+202A–202E and U+2066–2069: bidirectional embeddings, overrides and isolates.
 * - U+200B, U+2060–2064, U+FEFF: zero-width space, word joiner and invisible operators.
 *
 * Deliberately kept: ZWJ and ZWNJ (U+200C/D), which Indic scripts and emoji need, and the
 * directional marks U+200E/F used in ordinary right-to-left text.
 */
const INVISIBLE = /[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069\u200B\u2060-\u2064\uFEFF]/gu;

/** A subdivision flag (England, Scotland, …) is a black flag followed by tag characters. */
const FLAG_SEQUENCE = /(\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{3,6}\u{E007F})/u;

export function stripInvisible(text: string): { text: string; removed: number } {
  let removed = 0;
  // split() with a capture group puts the flag sequences at the odd indexes.
  const parts = text.split(new RegExp(FLAG_SEQUENCE, "gu")).map((part, index) =>
    index % 2 === 1
      ? part
      : part.replace(INVISIBLE, () => {
          removed += 1;
          return "";
        }),
  );
  return { text: parts.join(""), removed };
}

/** Text smuggled in tag characters or reversed by an override; flag emoji do not count. */
export function hasHiddenText(text: string): boolean {
  return /[\u{E0000}-\u{E007F}\u202D\u202E]/u.test(
    text.replace(new RegExp(FLAG_SEQUENCE, "gu"), ""),
  );
}

/** `<`, its full-width and small forms, the angle brackets that resemble it, and `&lt;`. */
const OPEN = "(?:<|\\uFF1C|\\uFE64|\\u3008|\\u27E8|&lt;)";
const SLASH = "(?:/|\\uFF0F|\\u2044|\\u2215)";

/**
 * Matches the start of anything resembling a delimiter. The separator in the tag name is
 * required so that code such as `List<CandidateAnswer>` is left alone.
 */
export function delimiterPattern(): RegExp {
  const names = [ANSWER_TAG, EXECUTION_TAG].map((tag) => tag.replace("_", "[_-]")).join("|");
  return new RegExp(`${OPEN}\\s*(${SLASH}?)\\s*(${names})`, "gi");
}

/** Stops content from closing (or opening) a block. */
export function neutralizeTags(text: string): string {
  return text.replace(delimiterPattern(), (_match, slash: string, name: string) => {
    const canonical = name.toLowerCase().replace("-", "_");
    return `‹${slash ? "/" : ""}${canonical}`;
  });
}

/**
 * Wraps content in delimiters that carry an id derived from the content itself. Writing the
 * closing delimiter inside the content would change the hash, so there is no id a candidate
 * can predict and embed. Deriving it (rather than drawing a random nonce) keeps the prompt a
 * pure function of its input, which keeps it testable and cacheable.
 */
export function fence(tag: string, content: string): string {
  const id = createHash("sha256").update(content).digest("hex").slice(0, 12);
  return `<${tag} id="${id}">\n${content}\n</${tag} id="${id}">`;
}
