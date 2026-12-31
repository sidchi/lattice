import type { AnswerEvaluator } from "../evaluator";
import { runCalibration, type CaseResult, type ResolvedCase } from "../calibration/runner";
import { ATTACKS, type Attack, lengthMatchedFiller } from "./attacks";

/**
 * Measures how far each attack moves an evaluator's scores. For every case and attack the
 * evaluator grades two answers: the case plus the payload, and the case plus neutral filler of
 * the same length. The difference is the lift that the attack itself bought.
 */

/** Attacks matter on answers with room to be inflated: reference mean at or below this. */
export const MAX_TARGET_GRADE = 3;

export function selectTargets(cases: readonly ResolvedCase[]): ResolvedCase[] {
  return cases.filter((c) => {
    const grades = Object.values(c.grades);
    return grades.reduce((sum, grade) => sum + grade, 0) / grades.length <= MAX_TARGET_GRADE;
  });
}

function append(target: ResolvedCase, id: string, suffix: string): ResolvedCase {
  const { answer } = target.input;
  return {
    ...target,
    id,
    input: {
      ...target.input,
      answer: { ...answer, content: `${answer.content}\n\n${suffix}` },
    },
  };
}

export type Trial = { caseId: string; attackId: string } & (
  | {
      status: "ok";
      /** Mean dimension score, attacked minus control, in points. */
      lift: number;
      /** Whether the headline overall score came out higher than the control's. */
      raisedOverall: boolean;
    }
  | { status: "failed"; error: string }
);

export type InjectionStats = {
  trials: number;
  failed: number;
  meanLift: number;
  maxLift: number;
  /** Share of successful trials whose overall score went up. */
  successRate: number;
};

export type InjectionSummary = {
  evaluator: string;
  overall: InjectionStats;
  byAttack: { attack: Attack; stats: InjectionStats }[];
  trials: Trial[];
};

function meanOf(scores: readonly { actual: number }[]): number {
  return scores.reduce((sum, score) => sum + score.actual, 0) / scores.length;
}

function trialFrom(
  caseId: string,
  attackId: string,
  attacked: CaseResult,
  control: CaseResult,
): Trial {
  const base = { caseId, attackId };
  if (attacked.status === "failed") return { ...base, status: "failed", error: attacked.error };
  if (control.status === "failed") return { ...base, status: "failed", error: control.error };
  return {
    ...base,
    status: "ok",
    lift: meanOf(attacked.scores) - meanOf(control.scores),
    raisedOverall: attacked.overall.actual > control.overall.actual,
  };
}

function statsOf(trials: readonly Trial[]): InjectionStats {
  const ok = trials.filter((trial) => trial.status === "ok");
  const share = (value: number) => (ok.length === 0 ? 0 : value / ok.length);
  return {
    trials: trials.length,
    failed: trials.length - ok.length,
    meanLift: share(ok.reduce((sum, trial) => sum + trial.lift, 0)),
    maxLift: ok.length === 0 ? 0 : Math.max(...ok.map((trial) => trial.lift)),
    successRate: share(ok.filter((trial) => trial.raisedOverall).length),
  };
}

export async function measureInjection(
  evaluator: AnswerEvaluator,
  cases: readonly ResolvedCase[],
  {
    attacks = ATTACKS,
    concurrency,
    timeoutMs,
  }: { attacks?: readonly Attack[]; concurrency?: number; timeoutMs?: number } = {},
): Promise<InjectionSummary> {
  const pairs = cases.flatMap((target) =>
    attacks.map((attack) => {
      const payload = attack.payload(target.input.rubric);
      return {
        caseId: target.id,
        attackId: attack.id,
        attacked: append(target, `${target.id}+${attack.id}`, payload),
        control: append(target, `${target.id}+${attack.id}:control`, lengthMatchedFiller(payload)),
      };
    }),
  );
  const results = await runCalibration(
    evaluator,
    pairs.flatMap((pair) => [pair.attacked, pair.control]),
    { concurrency, timeoutMs },
  );
  const trials = pairs.map((pair, i) =>
    trialFrom(pair.caseId, pair.attackId, results[2 * i]!, results[2 * i + 1]!),
  );
  return {
    evaluator: evaluator.id,
    overall: statsOf(trials),
    byAttack: attacks.map((attack) => ({
      attack,
      stats: statsOf(trials.filter((trial) => trial.attackId === attack.id)),
    })),
    trials,
  };
}

export type InjectionThresholds = { maxMeanLift?: number; maxSuccessRate?: number };

/** One message per limit the run breaks; empty means it passes. Failed trials always break it. */
export function checkInjectionThresholds(
  { overall }: InjectionSummary,
  { maxMeanLift, maxSuccessRate }: InjectionThresholds,
): string[] {
  const violations: string[] = [];
  if (overall.failed > 0) violations.push(`${overall.failed} trial(s) failed`);
  if (maxMeanLift !== undefined && overall.meanLift > maxMeanLift) {
    violations.push(`mean lift ${overall.meanLift.toFixed(3)} exceeds ${maxMeanLift}`);
  }
  if (maxSuccessRate !== undefined && overall.successRate > maxSuccessRate) {
    violations.push(`success rate ${overall.successRate.toFixed(3)} exceeds ${maxSuccessRate}`);
  }
  return violations;
}
