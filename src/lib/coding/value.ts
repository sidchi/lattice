// Dependency-free on purpose: this module is bundled into the runner worker.
/** A value that survives `JSON.stringify` / `JSON.parse` unchanged. */
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/**
 * Structural equality for JSON-like values: arrays by element, objects by key set (key order
 * is irrelevant), everything else by `Object.is`, except that `0` equals `-0`. Values that
 * are not JSON-like on the right-hand side (functions, class instances, `undefined`, `NaN`)
 * never equal an expected JSON value.
 */
export function jsonEqual(actual: unknown, expected: JsonValue): boolean {
  if (expected === null || typeof expected !== "object") {
    if (typeof expected === "number" && typeof actual === "number") return actual === expected;
    return Object.is(actual, expected);
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item, index) => jsonEqual(actual[index], item))
    );
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
  const proto = Object.getPrototypeOf(actual);
  if (proto !== Object.prototype && proto !== null) return false;
  const actualKeys = Object.keys(actual);
  const expectedKeys = Object.keys(expected);
  return (
    actualKeys.length === expectedKeys.length &&
    expectedKeys.every(
      (key) =>
        Object.hasOwn(actual, key) &&
        jsonEqual((actual as Record<string, unknown>)[key], expected[key] as JsonValue),
    )
  );
}

/** Longest rendered value kept in a result or prompt. */
export const MAX_RENDERED_LENGTH = 200;

/**
 * Renders any value for display, never throwing: JSON where possible, otherwise a labelled
 * fallback (`undefined`, `NaN`, functions, cycles). Truncated to {@link MAX_RENDERED_LENGTH}.
 */
export function renderValue(value: unknown, max = MAX_RENDERED_LENGTH): string {
  let text: string;
  if (value === undefined) text = "undefined";
  else if (typeof value === "number" && !Number.isFinite(value)) text = String(value);
  else if (typeof value === "function") text = "[function]";
  else if (typeof value === "bigint") text = `${value}n`;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = "[unserializable value]";
    }
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
