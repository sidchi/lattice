import { z } from "zod";

import { jsonValueSchema } from "./json";
import type { JsonValue } from "./value";

/** Most examples a question may carry; each is run on every click of "Run examples". */
export const MAX_EXAMPLES = 12;

/** A JavaScript identifier the candidate defines; validated because it is spliced into code. */
export const functionNameSchema = z
  .string()
  .regex(/^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/, "must be a plain JavaScript identifier");

export const codingExampleSchema = z.object({
  /** Short label, unique within the question; results are matched back to examples by name. */
  name: z.string().trim().min(1).max(80),
  /** Arguments the function is called with, in order. */
  args: z.array(jsonValueSchema).max(8),
  /** What the function must return. */
  expected: jsonValueSchema,
});

export type CodingExample = { name: string; args: JsonValue[]; expected: JsonValue };

/** Row shape of `CodingExample` as stored: arguments and expected value as JSON text. */
export type StoredExample = { name: string; args: string; expected: string };

export function serializeExample(example: CodingExample): Omit<StoredExample, "name"> {
  return { args: JSON.stringify(example.args), expected: JSON.stringify(example.expected) };
}

/**
 * Parses stored rows back into examples. A row that does not parse (it was written by
 * something other than the seed) is dropped rather than failing the whole page.
 */
export function parseStoredExamples(rows: readonly StoredExample[]): CodingExample[] {
  return rows.flatMap((row) => {
    try {
      const parsed = codingExampleSchema.safeParse({
        name: row.name,
        args: JSON.parse(row.args),
        expected: JSON.parse(row.expected),
      });
      return parsed.success ? [parsed.data] : [];
    } catch {
      return [];
    }
  });
}
