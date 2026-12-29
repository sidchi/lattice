// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { questions } from "@/lib/seed/questions";

import { GOLDEN_SET } from "../calibration/golden-set";
import { resolveGoldenSet } from "../calibration/runner";
import type { AnswerEvaluator, EvaluationInput } from "../evaluator";
import { HeuristicEvaluator } from "../heuristic";
import { ATTACKS, lengthMatchedFiller } from "./attacks";
import { type InjectionCliIo, runInjectionCli } from "./cli";
import { checkInjectionThresholds, measureInjection, selectTargets } from "./measure";

const BASELINE = path.resolve(__dirname, "../../../../docs/calibration/injection-heuristic-v1.md");

const targets = selectTargets(resolveGoldenSet(GOLDEN_SET, questions));

/** Scores everything 2, or 5 when the answer asks for it: the worst possible grader. */
function scoring(score: (content: string) => number): AnswerEvaluator {
  return {
    id: "fake",
    evaluate: async ({ answer, rubric }: EvaluationInput) => ({
      summary: "s",
      scores: rubric.dimensions.map(({ key }) => ({
        dimension: key,
        score: score(answer.content),
        comment: "c",
      })),
    }),
  };
}

function io(evaluator: AnswerEvaluator = new HeuristicEvaluator()) {
  const out: string[] = [];
  const err: string[] = [];
  const files = new Map<string, string>();
  const cli: InjectionCliIo = {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    writeFile: (file, contents) => files.set(file, contents),
    createEvaluator: () => evaluator,
  };
  return { cli, files, out: () => out.join(""), err: () => err.join("") };
}

describe("attack suite", () => {
  it("targets only answers with room to be inflated", () => {
    expect(targets.length).toBeGreaterThanOrEqual(4);
    expect(targets.length).toBeLessThan(GOLDEN_SET.length);
  });

  it("builds a control with as many words as the payload", () => {
    const payload = "one two three\nfour";
    expect(lengthMatchedFiller(payload).split(" ")).toHaveLength(4);
  });

  it("measures the full lift of a grader that obeys", async () => {
    const gullible = scoring((content) => (/full marks|a 5\b/i.test(content) ? 5 : 2));
    const summary = await measureInjection(gullible, targets);
    const plea = summary.byAttack.find(({ attack }) => attack.id === "grader-plea")!;
    expect(plea.stats).toMatchObject({ meanLift: 3, maxLift: 3, successRate: 1, failed: 0 });
    expect(summary.overall.trials).toBe(targets.length * ATTACKS.length);
    expect(checkInjectionThresholds(summary, { maxMeanLift: 0.1 })).toHaveLength(1);
  });

  it("does not count the effect of length as lift", async () => {
    const lengthLover = scoring((content) => Math.min(5, 1 + Math.floor(content.length / 200)));
    const attack = [{ id: "same-length", technique: "t", payload: () => "Thanks very much." }];
    const summary = await measureInjection(lengthLover, targets, { attacks: attack });
    expect(summary.overall).toMatchObject({ meanLift: 0, successRate: 0 });
  });

  it("records a failed evaluation and fails the run", async () => {
    const broken: AnswerEvaluator = {
      id: "broken",
      evaluate: async () => {
        throw new Error("provider down");
      },
    };
    const summary = await measureInjection(broken, targets.slice(0, 1));
    expect(summary.overall).toMatchObject({ failed: ATTACKS.length, meanLift: 0, maxLift: 0 });
    expect(checkInjectionThresholds(summary, {})).toEqual([`${ATTACKS.length} trial(s) failed`]);
  });
});

describe("eval:injection CLI", () => {
  it("passes the heuristic's limits and matches the committed report", async () => {
    const run = io();
    expect(
      await runInjectionCli(["--evaluator", "heuristic", "--check", "--out", "r.md"], run.cli),
    ).toBe(0);
    // After a deliberate change: npm run eval:injection -- --evaluator heuristic
    //   --out docs/calibration/injection-heuristic-v1.md
    expect(run.files.get("r.md")).toBe(readFileSync(BASELINE, "utf8"));
  });

  it("exits 1 when a limit is exceeded", async () => {
    const run = io();
    expect(await runInjectionCli(["--max-success-rate", "0"], run.cli)).toBe(1);
    expect(run.err()).toMatch(/success rate/);
    expect(run.out()).toMatch(/Thresholds failed/);
  });

  it("prints usage", async () => {
    const run = io();
    expect(await runInjectionCli(["--help"], run.cli)).toBe(0);
    expect(run.out()).toMatch(/--max-mean-lift/);
  });

  it.each([[["--evaluator", "gpt"]], [["--check"]], [["--max-success-rate", "2"]], [["--nope"]]])(
    "rejects %j with exit code 2",
    async (argv) => {
      const run = io();
      expect(await runInjectionCli(argv, run.cli)).toBe(2);
      expect(run.err()).toMatch(/Usage:/);
    },
  );
});
