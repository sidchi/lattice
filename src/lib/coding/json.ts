import { z } from "zod";

import type { JsonValue } from "./value";

/**
 * Zod schema for {@link JsonValue}. Finite numbers only (JSON has no NaN or Infinity), and
 * plain objects only, so an example can be stored as text and compared after a round trip.
 */
export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);
