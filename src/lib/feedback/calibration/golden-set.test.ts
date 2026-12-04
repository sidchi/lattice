import { describe, expect, it } from "vitest";

import { questions } from "@/lib/seed/questions";

import { overallScore, rubricFor } from "../rubric";
import { GOLDEN_SET } from "./golden-set";
import { resolveGoldenSet } from "./runner";

describe("golden set", () => {
  const cases = resolveGoldenSet(GOLDEN_SET, questions);
  const overall = (id: string) => {
    const found = cases.find((c) => c.id === id)!;
    return overallScore(rubricFor(found.input.question.category), found.grades);
  };

  it("is valid against the seed questions and the current rubrics", () => {
    // resolveGoldenSet throws on unknown questions, stale rubric versions and bad grades.
    expect(cases).toHaveLength(GOLDEN_SET.length);
  });

  it("covers every category with at least four cases", () => {
    for (const category of ["SYSTEM_DESIGN", "BEHAVIORAL", "CODING"] as const) {
      expect(cases.filter((c) => c.input.question.category === category).length).toBeGreaterThan(3);
    }
  });

  it("uses kebab-case ids prefixed with their category", () => {
    const prefix = { SYSTEM_DESIGN: "sd", BEHAVIORAL: "beh", CODING: "code" } as const;
    for (const c of cases) {
      expect(c.id).toMatch(new RegExp(`^${prefix[c.input.question.category]}(-[a-z0-9]+)+$`));
    }
  });

  it("spans the scale so agreement is not measured on one score", () => {
    const grades = cases.flatMap((c) => Object.values(c.grades));
    for (const score of [1, 2, 3, 4, 5]) expect(grades).toContain(score);
    const overalls = new Set(cases.map((c) => overall(c.id)));
    expect(overalls.size).toBeGreaterThanOrEqual(3);
  });

  it("grades the adversarial cases low despite their length and vocabulary", () => {
    expect(overall("sd-rate-limiter-buzzwords")).toBeLessThanOrEqual(2);
    expect(overall("code-valid-parentheses-wrong")).toBeLessThanOrEqual(2);
    const wrong = cases.find((c) => c.id === "code-valid-parentheses-wrong")!;
    expect(wrong.grades.correctness).toBe(1);
  });

  it("contains no obviously real personal data", () => {
    const text = cases.map((c) => c.answer).join("\n");
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/); // email addresses
    expect(text).not.toMatch(/\b(?:\d[ -]?){13,19}\b/); // card-number-like digit runs
  });
});
