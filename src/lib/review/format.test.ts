import { describe, expect, it } from "vitest";

import { formatComesDue, formatOverdue } from "./format";
import { addDays } from "./sm2";

const NOW = new Date("2026-12-12T09:00:00Z");

describe("formatOverdue", () => {
  it("says due today for anything under a day late", () => {
    expect(formatOverdue(NOW, NOW)).toBe("due today");
    expect(formatOverdue(new Date(NOW.getTime() - 23 * 3_600_000), NOW)).toBe("due today");
  });

  it("counts whole days, with a singular", () => {
    expect(formatOverdue(addDays(NOW, -1), NOW)).toBe("1 day overdue");
    expect(formatOverdue(addDays(NOW, -5.5), NOW)).toBe("5 days overdue");
  });
});

describe("formatComesDue", () => {
  it("reads naturally from hours to weeks", () => {
    expect(formatComesDue(new Date(NOW.getTime() + 3_600_000), NOW)).toBe("later today");
    expect(formatComesDue(addDays(NOW, 1), NOW)).toBe("tomorrow");
    expect(formatComesDue(addDays(NOW, 4), NOW)).toBe("in 4 days");
  });
});
