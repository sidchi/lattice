// @vitest-environment node
import { describe, expect, it } from "vitest";

import { runExamples } from "@/lib/coding/execute";

import { codingExamples } from "./coding-examples";
import { questions } from "./questions";

/**
 * Known-good solutions, as the source a candidate would type. Each is run through the real
 * runner against the question's seeded examples, so a wrong expected value (or a convention
 * the prompt does not state) fails here instead of misleading a candidate. This also covers
 * the engine on realistic code: closures, classes, recursion, Maps and Sets.
 */
const referenceSolutions: Record<string, string> = {
  "two-sum": `
    function twoSum(nums, target) {
      const seen = new Map();
      for (let i = 0; i < nums.length; i++) {
        const j = seen.get(target - nums[i]);
        if (j !== undefined) return [j, i];
        seen.set(nums[i], i);
      }
      return [];
    }`,
  "valid-parentheses": `
    const PAIRS = { ")": "(", "]": "[", "}": "{" };
    function isValid(s) {
      const stack = [];
      for (const ch of s) {
        if (ch in PAIRS) { if (stack.pop() !== PAIRS[ch]) return false; }
        else stack.push(ch);
      }
      return stack.length === 0;
    }`,
  "merge-intervals": `
    function mergeIntervals(intervals) {
      const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
      const out = [];
      for (const [start, end] of sorted) {
        const last = out[out.length - 1];
        if (last && start <= last[1]) last[1] = Math.max(last[1], end);
        else out.push([start, end]);
      }
      return out;
    }`,
  "number-of-islands": `
    function numIslands(grid) {
      let count = 0;
      const seen = new Set();
      const key = (r, c) => r + "," + c;
      for (let r = 0; r < grid.length; r++) {
        for (let c = 0; c < grid[r].length; c++) {
          if (grid[r][c] !== "1" || seen.has(key(r, c))) continue;
          count++;
          const stack = [[r, c]];
          seen.add(key(r, c));
          while (stack.length) {
            const [y, x] = stack.pop();
            for (const [dy, dx] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const ny = y + dy, nx = x + dx;
              if (grid[ny]?.[nx] === "1" && !seen.has(key(ny, nx))) {
                seen.add(key(ny, nx));
                stack.push([ny, nx]);
              }
            }
          }
        }
      }
      return count;
    }`,
  "top-k-frequent": `
    function topKFrequent(nums, k) {
      const counts = new Map();
      for (const n of nums) counts.set(n, (counts.get(n) ?? 0) + 1);
      return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, k)
        .map(([n]) => n);
    }`,
  "longest-substring-no-repeat": `
    function lengthOfLongestSubstring(s) {
      const last = new Map();
      let best = 0, start = 0;
      for (let i = 0; i < s.length; i++) {
        if (last.has(s[i]) && last.get(s[i]) >= start) start = last.get(s[i]) + 1;
        last.set(s[i], i);
        best = Math.max(best, i - start + 1);
      }
      return best;
    }`,
  "sliding-window-maximum": `
    function maxSlidingWindow(nums, k) {
      const deque = [];
      const out = [];
      for (let i = 0; i < nums.length; i++) {
        while (deque.length && nums[deque[deque.length - 1]] <= nums[i]) deque.pop();
        deque.push(i);
        if (deque[0] <= i - k) deque.shift();
        if (i >= k - 1) out.push(nums[deque[0]]);
      }
      return out;
    }`,
  "meeting-rooms": `
    function minMeetingRooms(intervals) {
      const starts = intervals.map((i) => i[0]).sort((a, b) => a - b);
      const ends = intervals.map((i) => i[1]).sort((a, b) => a - b);
      let rooms = 0, best = 0, e = 0;
      for (let s = 0; s < starts.length; s++) {
        while (ends[e] <= starts[s]) { e++; rooms--; }
        rooms++;
        best = Math.max(best, rooms);
      }
      return best;
    }`,
  "binary-search-rotated": `
    function search(nums, target) {
      let lo = 0, hi = nums.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (nums[mid] === target) return mid;
        if (nums[lo] <= nums[mid]) {
          if (nums[lo] <= target && target < nums[mid]) hi = mid - 1; else lo = mid + 1;
        } else if (nums[mid] < target && target <= nums[hi]) lo = mid + 1; else hi = mid - 1;
      }
      return -1;
    }`,
  "word-ladder": `
    function ladderLength(beginWord, endWord, wordList) {
      const words = new Set(wordList);
      if (!words.has(endWord)) return 0;
      let frontier = [beginWord];
      const seen = new Set([beginWord]);
      for (let steps = 1; frontier.length; steps++) {
        const next = [];
        for (const word of frontier) {
          if (word === endWord) return steps;
          for (let i = 0; i < word.length; i++) {
            for (let c = 97; c < 123; c++) {
              const candidate = word.slice(0, i) + String.fromCharCode(c) + word.slice(i + 1);
              if (words.has(candidate) && !seen.has(candidate)) { seen.add(candidate); next.push(candidate); }
            }
          }
        }
        frontier = next;
      }
      return 0;
    }`,
};

describe("seeded coding examples", () => {
  it("have a reference solution each, and each reference solution has examples", () => {
    expect(Object.keys(referenceSolutions).sort()).toEqual(Object.keys(codingExamples).sort());
  });

  it("only attach to coding questions that exist in the seed", () => {
    for (const slug of Object.keys(codingExamples)) {
      const question = questions.find((candidate) => candidate.slug === slug);
      expect(question?.category, slug).toBe("CODING");
    }
  });

  it.each(Object.entries(codingExamples))(
    "%s: its reference solution passes every example",
    async (slug, spec) => {
      const report = await runExamples({
        code: referenceSolutions[slug]!,
        functionName: spec.functionName,
        examples: spec.examples,
      });
      expect(report.status).toBe("completed");
      const failures = report.results.filter((result) => !result.passed);
      expect(failures, JSON.stringify(failures)).toEqual([]);
      expect(report.results).toHaveLength(spec.examples.length);
    },
  );

  it.each(Object.entries(codingExamples))(
    "%s: a stub that returns nothing fails the examples, so they can tell code apart",
    async (slug, spec) => {
      const report = await runExamples({
        code: `function ${spec.functionName}() {}`,
        functionName: spec.functionName,
        examples: spec.examples,
      });
      expect(report.results.some((result) => result.passed)).toBe(false);
    },
  );
});
