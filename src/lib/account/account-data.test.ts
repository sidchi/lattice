// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");

/**
 * Models that point at `User`, and what the account export does with each. A new user-owned
 * model fails this test until someone decides, which is the point: account data rights must
 * not silently miss a table. Keep in step with docs/account-data.md.
 */
const USER_OWNED_MODELS = {
  PracticeSession: "exported",
  FeedbackBudget: "excluded: operational rate-limit state",
  ReviewCard: "exported",
} as const;

/** Models reachable only through a user-owned model (cascade from it), and their treatment. */
const OWNED_THROUGH_SESSIONS = {
  Answer: "exported",
  Feedback: "exported",
  FeedbackScore: "exported",
  FeedbackJob: "excluded: operational queue state with operator-facing errors",
  ShadowEvaluation: "excluded: unvalidated candidate scores, never shown or acted on per user",
  ShadowScore: "excluded: rows of ShadowEvaluation",
} as const;

function parseModels(schema: string): Map<string, string[]> {
  const models = new Map<string, string[]>();
  for (const match of schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) {
    models.set(match[1]!, match[2]!.split("\n"));
  }
  return models;
}

describe.each(["prisma/schema.prisma", "prisma/postgres/schema.prisma"])("%s", (file) => {
  const models = parseModels(readFileSync(path.join(ROOT, file), "utf8"));

  /** Relation fields typed `User` (not `User[]`): the foreign keys that own a row. */
  const userRelations = [...models].flatMap(([model, lines]) =>
    lines
      .filter((line) => /^\s*\w+\s+User\??\s+@relation\(/.test(line))
      .map((line) => ({ model, line: line.trim() })),
  );

  it("has the user-owned models this feature knows about, and no others", () => {
    expect(userRelations.map(({ model }) => model).sort()).toEqual(
      Object.keys(USER_OWNED_MODELS).sort(),
    );
  });

  it("deletes every user-owned row when the user goes (ON DELETE CASCADE)", () => {
    for (const { model, line } of userRelations) {
      expect(line, `${model} must cascade from User`).toContain("onDelete: Cascade");
    }
  });

  it("cascades from each model owned through a session, so deleting sessions leaves no orphans", () => {
    const relationTo = (model: string, target: string) =>
      (models.get(model) ?? []).filter((line) =>
        new RegExp(`^\\s*\\w+\\s+${target}\\s+@relation\\(`).test(line),
      );
    expect(relationTo("Answer", "PracticeSession")[0]).toContain("onDelete: Cascade");
    expect(relationTo("Feedback", "Answer")[0]).toContain("onDelete: Cascade");
    expect(relationTo("FeedbackScore", "Feedback")[0]).toContain("onDelete: Cascade");
    expect(relationTo("FeedbackJob", "Answer")[0]).toContain("onDelete: Cascade");
    expect(relationTo("ShadowEvaluation", "Answer")[0]).toContain("onDelete: Cascade");
    expect(relationTo("ShadowScore", "ShadowEvaluation")[0]).toContain("onDelete: Cascade");
    expect(Object.keys(OWNED_THROUGH_SESSIONS).sort()).toEqual(
      [
        "Answer",
        "Feedback",
        "FeedbackJob",
        "FeedbackScore",
        "ShadowEvaluation",
        "ShadowScore",
      ].sort(),
    );
  });
});
