import type { PrismaClient } from "@/generated/prisma/client";
import type { QuestionCategory } from "@/generated/prisma/enums";

import { fixed, percent, signed } from "./calibration/runner";
import { agreement, type AgreementStats, type ScorePair } from "./calibration/metrics";

/**
 * Turns recorded shadow evaluations into a promotion decision per (live, candidate) pair.
 *
 * Agreement with the live evaluator is not accuracy: a better grader *should* disagree
 * sometimes. The question answered here is narrower, and the one production traffic can
 * answer: would switching be a surprise? Is the candidate reliable, does it score the same
 * real answers about the same way, and is it no more lenient or harsh. Whether it is *right*
 * is the golden set's job (`npm run eval:feedback`), which promotion needs as well.
 */

export type PromotionCriteria = {
  /** Successful comparisons needed before any verdict other than a reliability failure. */
  minSamples: number;
  /** Largest share of candidate runs that may fail. */
  maxFailureRate: number;
  minWithinOne: number;
  minQwk: number;
  /** Largest |mean candidate − live|, overall and in any category with enough scores. */
  maxAbsBias: number;
};

export const DEFAULT_CRITERIA: PromotionCriteria = {
  minSamples: 100,
  maxFailureRate: 0.02,
  minWithinOne: 0.9,
  minQwk: 0.6,
  maxAbsBias: 0.25,
};

/** A category's bias is only judged once it has this many dimension scores. */
export const MIN_CATEGORY_SCORES = 30;

export type ShadowRecord = {
  liveEvaluator: string;
  livePromptVersion: number | null;
  candidateEvaluator: string;
  candidatePromptVersion: number | null;
  category: QuestionCategory;
  errorKind: string | null;
  liveLatencyMs: number;
  liveInputTokens: number | null;
  liveOutputTokens: number | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  scores: { liveScore: number; candidateScore: number }[];
};

export type Verdict = "promote" | "hold" | "insufficient-data";

type Cost = { latencyMs: number | null; tokens: number | null };

export type Comparison = {
  live: string;
  candidate: string;
  samples: number;
  failures: number;
  agreement: AgreementStats;
  byCategory: { category: QuestionCategory; stats: AgreementStats }[];
  /** Mean per successful comparison. */
  cost: { live: Cost; candidate: Cost };
  verdict: Verdict;
  /** Why it is not "promote"; empty when it is. */
  reasons: string[];
};

const label = (evaluator: string, version: number | null) =>
  version === null ? evaluator : `${evaluator} (prompt v${version})`;

function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((sum, v) => sum + v, 0) / values.length;
}

function totalTokens(input: number | null, output: number | null): number[] {
  return input === null || output === null ? [] : [input + output];
}

const pairs = (records: readonly ShadowRecord[]): ScorePair[] =>
  records.flatMap((record) =>
    // The live score is the reference, so positive bias means the candidate is more lenient.
    record.scores.map((s) => ({ expected: s.liveScore, actual: s.candidateScore })),
  );

function compare(records: readonly ShadowRecord[], criteria: PromotionCriteria): Comparison {
  const first = records[0]!;
  const ok = records.filter((record) => record.errorKind === null);
  const failures = records.length - ok.length;
  const overall = agreement(pairs(ok));
  const byCategory = [...new Set(ok.map((record) => record.category))].sort().map((category) => ({
    category,
    stats: agreement(pairs(ok.filter((record) => record.category === category))),
  }));

  const reasons: string[] = [];
  const failureRate = failures / records.length;
  const unreliable = records.length >= criteria.minSamples && failureRate > criteria.maxFailureRate;
  if (unreliable) {
    reasons.push(
      `failure rate ${percent(failureRate)} is above ${percent(criteria.maxFailureRate)}`,
    );
  }
  let verdict: Verdict;
  if (ok.length < criteria.minSamples) {
    reasons.push(`${ok.length} successful comparison(s), need ${criteria.minSamples}`);
    verdict = unreliable ? "hold" : "insufficient-data";
  } else {
    if (overall.withinOne < criteria.minWithinOne) {
      reasons.push(
        `within-one agreement ${percent(overall.withinOne)} is below ${percent(criteria.minWithinOne)}`,
      );
    }
    // Undefined kappa means both sides gave one identical score to everything.
    if (overall.qwk !== null && overall.qwk < criteria.minQwk) {
      reasons.push(`QWK ${fixed(overall.qwk)} is below ${fixed(criteria.minQwk)}`);
    }
    const biases = [
      { where: "overall", stats: overall },
      // Per category too: opposite shifts must not cancel out.
      ...byCategory
        .filter((c) => c.stats.n >= MIN_CATEGORY_SCORES)
        .map((c) => ({ where: c.category as string, stats: c.stats })),
    ];
    for (const { where, stats } of biases) {
      if (Math.abs(stats.bias) > criteria.maxAbsBias) {
        reasons.push(`${where} bias ${signed(stats.bias)} exceeds ±${fixed(criteria.maxAbsBias)}`);
      }
    }
    verdict = reasons.length === 0 ? "promote" : "hold";
  }

  return {
    live: label(first.liveEvaluator, first.livePromptVersion),
    candidate: label(first.candidateEvaluator, first.candidatePromptVersion),
    samples: ok.length,
    failures,
    agreement: overall,
    byCategory,
    cost: {
      live: {
        latencyMs: mean(ok.map((r) => r.liveLatencyMs)),
        tokens: mean(ok.flatMap((r) => totalTokens(r.liveInputTokens, r.liveOutputTokens))),
      },
      candidate: {
        latencyMs: mean(ok.map((r) => r.latencyMs)),
        tokens: mean(ok.flatMap((r) => totalTokens(r.inputTokens, r.outputTokens))),
      },
    },
    verdict,
    reasons,
  };
}

/** One comparison per (live, candidate) pair, so a change of either never mixes samples. */
export function compareShadows(
  records: readonly ShadowRecord[],
  criteria: PromotionCriteria = DEFAULT_CRITERIA,
): Comparison[] {
  const groups = new Map<string, ShadowRecord[]>();
  for (const record of records) {
    const key = JSON.stringify([
      record.liveEvaluator,
      record.livePromptVersion,
      record.candidateEvaluator,
      record.candidatePromptVersion,
    ]);
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, group]) => compare(group, criteria));
}

export async function loadShadowRecords(
  prisma: PrismaClient,
  { since }: { since?: Date } = {},
): Promise<ShadowRecord[]> {
  const rows = await prisma.shadowEvaluation.findMany({
    where: since && { createdAt: { gte: since } },
    include: {
      scores: { select: { liveScore: true, candidateScore: true } },
      answer: { select: { question: { select: { category: true } } } },
    },
  });
  return rows.map(({ answer, ...row }) => ({ ...row, category: answer.question.category }));
}

const VERDICT_LABEL: Record<Verdict, string> = {
  promote: "PROMOTE (after the golden-set run passes)",
  hold: "HOLD",
  "insufficient-data": "INSUFFICIENT DATA",
};

const amount = (value: number | null) => (value === null ? "n/a" : String(Math.round(value)));

export function renderShadowReport(comparisons: readonly Comparison[]): string {
  const lines = ["# Shadow evaluation report", ""];
  if (comparisons.length === 0) lines.push("No shadow evaluations recorded.", "");
  for (const c of comparisons) {
    const row = (name: string, s: AgreementStats) =>
      `| ${name} | ${s.n} | ${percent(s.exact)} | ${percent(s.withinOne)} | ${fixed(s.mae)} | ${signed(s.bias)} | ${fixed(s.qwk)} |`;
    lines.push(
      `## ${c.candidate} vs. live ${c.live}`,
      "",
      `**Verdict: ${VERDICT_LABEL[c.verdict]}**`,
      "",
      ...c.reasons.map((reason) => `- ${reason}`),
      ...(c.reasons.length > 0 ? [""] : []),
      `${c.samples} successful comparison(s), ${c.failures} candidate failure(s). Bias is candidate minus live.`,
      "",
      "| Scope | Scores | Exact | Within one | MAE | Bias | QWK |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      row("All", c.agreement),
      ...c.byCategory.map((entry) => row(entry.category, entry.stats)),
      "",
      "| Mean per evaluation | Latency (ms) | Tokens |",
      "| --- | ---: | ---: |",
      `| Live | ${amount(c.cost.live.latencyMs)} | ${amount(c.cost.live.tokens)} |`,
      `| Candidate | ${amount(c.cost.candidate.latencyMs)} | ${amount(c.cost.candidate.tokens)} |`,
      "",
    );
  }
  return lines.join("\n");
}
