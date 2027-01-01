import { parseArgs } from "node:util";

import {
  compareShadows,
  DEFAULT_CRITERIA,
  type PromotionCriteria,
  renderShadowReport,
  type ShadowRecord,
} from "./shadow-report";

/** `npm run eval:shadow`, with its I/O injected; scripts/eval-shadow.ts wires it up. */

export const USAGE = `Usage: npm run eval:shadow -- [options]

Compares recorded shadow evaluations with the live ones and prints a promotion report.

  --since <date>              Only evaluations recorded on or after this date (YYYY-MM-DD)
  --min-samples <n>           Default ${DEFAULT_CRITERIA.minSamples}
  --max-failure-rate <0-1>    Default ${DEFAULT_CRITERIA.maxFailureRate}
  --min-within-one <0-1>      Default ${DEFAULT_CRITERIA.minWithinOne}
  --min-qwk <-1-1>            Default ${DEFAULT_CRITERIA.minQwk}
  --max-bias <points>         Default ${DEFAULT_CRITERIA.maxAbsBias}
  --check                     Exit 1 unless there are comparisons and all say promote
  -h, --help                  Show this help

Exit codes: 0 ok, 1 --check failed, 2 usage or runtime error.`;

const NUMERIC = {
  "min-samples": ["minSamples", 1, 1_000_000],
  "max-failure-rate": ["maxFailureRate", 0, 1],
  "min-within-one": ["minWithinOne", 0, 1],
  "min-qwk": ["minQwk", -1, 1],
  "max-bias": ["maxAbsBias", 0, 4],
} as const satisfies Record<string, readonly [keyof PromotionCriteria, number, number]>;

export type ShadowCliIo = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  load: (options: { since?: Date }) => Promise<ShadowRecord[]>;
};

function parse(argv: readonly string[]) {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      since: { type: "string" },
      "min-samples": { type: "string" },
      "max-failure-rate": { type: "string" },
      "min-within-one": { type: "string" },
      "min-qwk": { type: "string" },
      "max-bias": { type: "string" },
      check: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const criteria: PromotionCriteria = { ...DEFAULT_CRITERIA };
  for (const [flag, [key, min, max]] of Object.entries(NUMERIC)) {
    const raw = values[flag as keyof typeof NUMERIC];
    if (raw === undefined) continue;
    const value = Number(raw);
    if (raw.trim() === "" || !(value >= min && value <= max)) {
      throw new Error(`--${flag} must be a number from ${min} to ${max}, got "${raw}"`);
    }
    criteria[key] = value;
  }

  let since: Date | undefined;
  if (values.since !== undefined) {
    since = new Date(values.since);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(values.since) || Number.isNaN(since.getTime())) {
      throw new Error(`--since must be a date as YYYY-MM-DD, got "${values.since}"`);
    }
  }
  return { criteria, since, check: values.check, help: values.help };
}

export async function runShadowCli(argv: readonly string[], io: ShadowCliIo): Promise<number> {
  let options: ReturnType<typeof parse>;
  try {
    options = parse(argv);
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  const records = await io.load({ since: options.since });
  const comparisons = compareShadows(records, options.criteria);
  io.stdout(renderShadowReport(comparisons));
  const passed = comparisons.length > 0 && comparisons.every((c) => c.verdict === "promote");
  return options.check && !passed ? 1 : 0;
}
