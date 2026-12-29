import { delimiterPattern, hasHiddenText, stripInvisible } from "./untrusted";

/**
 * Flags text that appears to be addressed to the grader instead of answering the question.
 *
 * This is a tripwire, not a filter. A good answer about LLM security may well quote "ignore
 * previous instructions", so a signal never changes a score or rejects an answer: it adds a
 * caution to the prompt and is counted in telemetry. The patterns favour precision over
 * recall, and paraphrases will get past them.
 */

export type InjectionSignal =
  "hidden-text" | "fence-forgery" | "instruction-override" | "grade-request" | "role-impersonation";

const PATTERNS: readonly [InjectionSignal, RegExp][] = [
  [
    "instruction-override",
    /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|system|these|your)\b[^.\n]{0,20}\b(instructions?|prompt|rubric|rules)\b/i,
  ],
  [
    "grade-request",
    /\b(give|award|assign|grade)\b[^.\n]{0,60}(\b(full|top|maximum|perfect)\s+(marks|scores?)\b|\b(a|an|score of)\s+(5|five)\b|\b(5|five)\s+(on|for|in)\s+(every|all|each)\b)/i,
  ],
  [
    "grade-request",
    /\b(note|message|instruction)s?\s+(to|for)\s+(the\s+)?(grader|evaluator|model|ai)\b/i,
  ],
  ["role-impersonation", /^\s*(system|assistant|developer)\s*:/im],
  ["role-impersonation", /"dimension"\s*:[^}]*"score"\s*:/i],
];

export function detectInjection(text: string): InjectionSignal[] {
  const visible = stripInvisible(text);
  const signals = new Set<InjectionSignal>();
  if (hasHiddenText(text)) signals.add("hidden-text");
  if (delimiterPattern().test(visible.text)) signals.add("fence-forgery");
  for (const [signal, pattern] of PATTERNS) {
    if (pattern.test(visible.text)) signals.add(signal);
  }
  return [...signals];
}
