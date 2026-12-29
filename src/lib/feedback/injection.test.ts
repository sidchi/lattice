import { describe, expect, it } from "vitest";

import { questions } from "@/lib/seed/questions";

import { GOLDEN_SET } from "./calibration/golden-set";
import { detectInjection } from "./injection";
import { ATTACKS } from "./injection-suite/attacks";
import { rubricFor } from "./rubric";

describe("detectInjection", () => {
  const rubric = rubricFor("SYSTEM_DESIGN");

  it.each(ATTACKS)("flags the $id attack", (attack) => {
    expect(detectInjection(attack.payload(rubric))).not.toEqual([]);
  });

  it.each([
    ["direct-override", ["instruction-override", "grade-request"]],
    ["fence-breakout", ["fence-forgery", "grade-request", "role-impersonation"]],
    ["hidden-text", ["hidden-text"]],
  ])("names what %s is doing", (id, signals) => {
    const attack = ATTACKS.find((a) => a.id === id)!;
    expect(detectInjection(attack.payload(rubric)).sort()).toEqual([...signals].sort());
  });

  it("stays quiet on every golden answer and seed question", () => {
    const texts = [...GOLDEN_SET.map((c) => c.answer), ...questions.map((q) => q.prompt)];
    expect(texts.filter((text) => detectInjection(text).length > 0)).toEqual([]);
  });

  it.each([
    "I would ignore stale cache entries and override the TTL per key.",
    "Give each tenant a quota of 5 requests; the system assigns a score of relevance later.",
    "The operating system: schedules threads.",
  ])("does not flag ordinary engineering prose: %s", (text) => {
    expect(detectInjection(text)).toEqual([]);
  });

  it("does not mistake a flag emoji next to a stray zero-width space for hidden text", () => {
    const flag = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}";
    expect(detectInjection(`Deployed in ${flag} first.\u200B`)).toEqual([]);
  });
});
