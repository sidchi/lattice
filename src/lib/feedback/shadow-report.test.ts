import { describe, expect, it, vi } from "vitest";

import { runShadowCli } from "./shadow-cli";
import {
  compareShadows,
  DEFAULT_CRITERIA,
  renderShadowReport,
  type ShadowRecord,
} from "./shadow-report";

function record(
  live: number,
  candidate: number,
  overrides: Partial<ShadowRecord> = {},
): ShadowRecord {
  return {
    liveEvaluator: "fake:model-1",
    livePromptVersion: 1,
    candidateEvaluator: "fake:model-1",
    candidatePromptVersion: 2,
    category: "CODING",
    errorKind: null,
    liveLatencyMs: 100,
    liveInputTokens: 500,
    liveOutputTokens: 100,
    latencyMs: 150,
    inputTokens: 600,
    outputTokens: 100,
    scores: [{ liveScore: live, candidateScore: candidate }],
    ...overrides,
  };
}

/** `count` records cycling through every score, shifted by `offset` for the candidate. */
const spread = (count: number, offset = 0, overrides: Partial<ShadowRecord> = {}) =>
  Array.from({ length: count }, (_, i) => {
    const live = (i % 5) + 1;
    return record(live, Math.min(5, Math.max(1, live + offset)), overrides);
  });

const failed = { errorKind: "timeout", scores: [] };

describe("compareShadows", () => {
  it("promotes a candidate that is reliable and agrees", () => {
    const [comparison] = compareShadows(spread(100));

    expect(comparison).toMatchObject({
      live: "fake:model-1 (prompt v1)",
      candidate: "fake:model-1 (prompt v2)",
      samples: 100,
      failures: 0,
      verdict: "promote",
      reasons: [],
      cost: {
        live: { latencyMs: 100, tokens: 600 },
        candidate: { latencyMs: 150, tokens: 700 },
      },
    });
  });

  it("waits for enough successful comparisons", () => {
    const [comparison] = compareShadows(spread(99));

    expect(comparison!.verdict).toBe("insufficient-data");
    expect(comparison!.reasons).toEqual(["99 successful comparison(s), need 100"]);
  });

  it("holds a lenient candidate", () => {
    const [comparison] = compareShadows(spread(100, 1));

    expect(comparison!.verdict).toBe("hold");
    expect(comparison!.reasons.join()).toContain("overall bias +0.80 exceeds ±0.25");
  });

  it("holds opposite category shifts that cancel out overall", () => {
    const records = [...spread(60, 1), ...spread(60, -1, { category: "BEHAVIORAL" })];

    const [comparison] = compareShadows(records);

    expect(comparison!.agreement.bias).toBeCloseTo(0);
    expect(comparison!.verdict).toBe("hold");
    expect(comparison!.reasons.join()).toMatch(/BEHAVIORAL bias −.*CODING bias \+/);
  });

  it("holds an unreliable candidate even before there are enough successes", () => {
    const records = [...spread(95), ...spread(5, 0, failed)];

    const [comparison] = compareShadows(records);

    expect(comparison!.verdict).toBe("hold");
    expect(comparison!.failures).toBe(5);
    expect(comparison!.reasons[0]).toBe("failure rate 5% is above 2%");
  });

  it("does not judge kappa when every score is identical", () => {
    const [comparison] = compareShadows(Array.from({ length: 100 }, () => record(3, 3)));

    expect(comparison!.agreement.qwk).toBeNull();
    expect(comparison!.verdict).toBe("promote");
  });

  it("never pools samples from different live or candidate versions", () => {
    const records = [...spread(100), ...spread(5, 0, { livePromptVersion: 2 })];

    expect(compareShadows(records).map((c) => c.samples)).toEqual([100, 5]);
  });
});

describe("renderShadowReport", () => {
  it("states the verdict, the reasons and both costs", () => {
    const report = renderShadowReport(compareShadows(spread(10, 1), DEFAULT_CRITERIA));

    expect(report).toContain("**Verdict: INSUFFICIENT DATA**");
    expect(report).toContain("- 10 successful comparison(s), need 100");
    expect(report).toContain("| Candidate | 150 | 700 |");
  });

  it("says so when there is nothing to compare", () => {
    expect(renderShadowReport([])).toContain("No shadow evaluations recorded.");
  });
});

describe("runShadowCli", () => {
  const cli = async (argv: string[], records: ShadowRecord[] = spread(100)) => {
    const out: string[] = [];
    const load = vi.fn(async () => records);
    const code = await runShadowCli(argv, {
      stdout: (text) => out.push(text),
      stderr: (text) => out.push(text),
      load,
    });
    return { code, out: out.join(""), load };
  };

  it("passes --check only when every comparison says promote", async () => {
    expect((await cli(["--check"])).code).toBe(0);
    expect((await cli(["--check"], spread(100, 1))).code).toBe(1);
    expect((await cli(["--check"], [])).code).toBe(1);
    expect((await cli([], spread(100, 1))).code).toBe(0);
  });

  it("applies the thresholds and date given", async () => {
    const { code, load } = await cli(
      ["--check", "--min-samples", "5", "--since", "2027-01-01"],
      spread(5),
    );

    expect(code).toBe(0);
    expect(load).toHaveBeenCalledWith({ since: new Date("2027-01-01T00:00:00Z") });
  });

  it.each([["--min-qwk", "2"], ["--max-bias", ""], ["--since", "yesterday"], ["--nope"]])(
    "exits 2 on bad arguments: %s %s",
    async (...argv) => {
      const { code, load } = await cli(argv.filter((a) => a !== undefined));

      expect(code).toBe(2);
      expect(load).not.toHaveBeenCalled();
    },
  );

  it("prints usage for --help", async () => {
    expect((await cli(["--help"])).out).toContain("Usage: npm run eval:shadow");
  });
});
