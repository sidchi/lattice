import type { CodingExample } from "@/lib/coding/examples";

/**
 * Runnable example tests for the coding questions whose answer is a single pure function
 * (roadmap item 16). Class- and structure-based questions (LRU cache, rate limiter, linked
 * lists, trees) stay free-text: the runner calls one function with JSON arguments, so they
 * have no honest way to be exercised.
 *
 * Every example is deliberately a visible, small case: the point is to let a candidate check
 * their code the way they would in an interview, not to grade hidden cases. Each question's
 * prompt states any convention the examples rely on (output order, what "overlap" means).
 * `reference-solutions.test.ts` runs a known-good solution over all of them, so a wrong
 * expected value fails CI instead of confusing a candidate.
 */
export type RunnableQuestion = { functionName: string; examples: CodingExample[] };

const ex = (name: string, args: CodingExample["args"], expected: CodingExample["expected"]) => ({
  name,
  args,
  expected,
});

export const codingExamples: Readonly<Record<string, RunnableQuestion>> = {
  "two-sum": {
    functionName: "twoSum",
    examples: [
      ex("basic pair", [[2, 7, 11, 15], 9], [0, 1]),
      ex("pair not at the start", [[3, 2, 4], 6], [1, 2]),
      ex("duplicate values", [[3, 3], 6], [0, 1]),
      ex("negative numbers", [[-1, -3, 5, 90], 4], [0, 2]),
      ex("longer input", [[1, 5, 8, 3, 9, 2], 17], [2, 4]),
    ],
  },
  "valid-parentheses": {
    functionName: "isValid",
    examples: [
      ex("one pair", ["()"], true),
      ex("three kinds in a row", ["()[]{}"], true),
      ex("nested", ["{[]}"], true),
      ex("mismatched kind", ["(]"], false),
      ex("interleaved", ["([)]"], false),
      ex("unclosed", ["(("], false),
      ex("closer first", [")"], false),
      ex("empty string", [""], true),
    ],
  },
  "merge-intervals": {
    functionName: "mergeIntervals",
    examples: [
      ex(
        "mixed overlaps",
        [
          [
            [1, 3],
            [2, 6],
            [8, 10],
            [15, 18],
          ],
        ],
        [
          [1, 6],
          [8, 10],
          [15, 18],
        ],
      ),
      ex(
        "touching ends merge",
        [
          [
            [1, 4],
            [4, 5],
          ],
        ],
        [[1, 5]],
      ),
      ex(
        "unsorted input",
        [
          [
            [8, 10],
            [1, 3],
            [2, 6],
          ],
        ],
        [
          [1, 6],
          [8, 10],
        ],
      ),
      ex(
        "one contains the rest",
        [
          [
            [1, 10],
            [2, 3],
            [4, 5],
          ],
        ],
        [[1, 10]],
      ),
      ex("single interval", [[[5, 7]]], [[5, 7]]),
      ex("no intervals", [[]], []),
    ],
  },
  "number-of-islands": {
    functionName: "numIslands",
    examples: [
      ex(
        "three islands",
        [
          [
            ["1", "1", "0", "0", "0"],
            ["1", "1", "0", "0", "0"],
            ["0", "0", "1", "0", "0"],
            ["0", "0", "0", "1", "1"],
          ],
        ],
        3,
      ),
      ex(
        "all water",
        [
          [
            ["0", "0"],
            ["0", "0"],
          ],
        ],
        0,
      ),
      ex(
        "diagonals do not connect",
        [
          [
            ["1", "0"],
            ["0", "1"],
          ],
        ],
        2,
      ),
      ex(
        "one winding island",
        [
          [
            ["1", "1", "1"],
            ["0", "0", "1"],
            ["1", "1", "1"],
          ],
        ],
        1,
      ),
      ex("empty grid", [[]], 0),
    ],
  },
  "top-k-frequent": {
    functionName: "topKFrequent",
    examples: [
      ex("clear winners", [[1, 1, 1, 2, 2, 3], 2], [1, 2]),
      ex("single element", [[1], 1], [1]),
      ex("tie broken by smaller value", [[4, 4, 5, 5, 6], 2], [4, 5]),
      ex("negative values", [[-1, -1, -2, -2, -2, 3], 2], [-2, -1]),
      ex("k equals the distinct count", [[3, 1, 2, 1], 3], [1, 2, 3]),
    ],
  },
  "longest-substring-no-repeat": {
    functionName: "lengthOfLongestSubstring",
    examples: [
      ex("repeats at the end", ["abcabcbb"], 3),
      ex("one repeated letter", ["bbbbb"], 1),
      ex("window in the middle", ["pwwkew"], 3),
      ex("empty string", [""], 0),
      ex("needs the window to slide back", ["dvdf"], 3),
      ex("repeat of an earlier letter", ["abba"], 2),
      ex("single space", [" "], 1),
    ],
  },
  "sliding-window-maximum": {
    functionName: "maxSlidingWindow",
    examples: [
      ex("classic", [[1, 3, -1, -3, 5, 3, 6, 7], 3], [3, 3, 5, 5, 6, 7]),
      ex("window of one", [[1, -1], 1], [1, -1]),
      ex("window is the whole array", [[9, 11], 2], [11]),
      ex("decreasing input", [[4, 3, 2, 1], 2], [4, 3, 2]),
      ex("maximum leaves the window", [[7, 2, 4], 2], [7, 4]),
    ],
  },
  "meeting-rooms": {
    functionName: "minMeetingRooms",
    examples: [
      ex(
        "one overlap",
        [
          [
            [0, 30],
            [5, 10],
            [15, 20],
          ],
        ],
        2,
      ),
      ex(
        "no overlap, unsorted",
        [
          [
            [7, 10],
            [2, 4],
          ],
        ],
        1,
      ),
      ex(
        "back to back",
        [
          [
            [1, 5],
            [5, 9],
          ],
        ],
        1,
      ),
      ex(
        "everything overlaps",
        [
          [
            [1, 10],
            [2, 9],
            [3, 8],
          ],
        ],
        3,
      ),
      ex(
        "two clusters",
        [
          [
            [1, 4],
            [2, 5],
            [6, 8],
            [7, 9],
          ],
        ],
        2,
      ),
      ex("no meetings", [[]], 0),
    ],
  },
  "binary-search-rotated": {
    functionName: "search",
    examples: [
      ex("target in the rotated half", [[4, 5, 6, 7, 0, 1, 2], 0], 4),
      ex("target absent", [[4, 5, 6, 7, 0, 1, 2], 3], -1),
      ex("single element, found", [[1], 1], 0),
      ex("single element, absent", [[1], 0], -1),
      ex("two elements", [[3, 1], 1], 1),
      ex("target at the front", [[5, 1, 3], 5], 0),
      ex("pivot near the end", [[2, 3, 4, 5, 6, 7, 8, 9, 1], 9], 7),
    ],
  },
  "word-ladder": {
    functionName: "ladderLength",
    examples: [
      ex("classic ladder", ["hit", "cog", ["hot", "dot", "dog", "lot", "log", "cog"]], 5),
      ex("end word not in the dictionary", ["hit", "cog", ["hot", "dot", "dog", "lot", "log"]], 0),
      ex("one step", ["hit", "hot", ["hot"]], 2),
      ex("no path", ["hot", "dog", ["hot", "dog"]], 0),
      ex("single letters", ["a", "c", ["a", "b", "c"]], 2),
      ex("direct neighbour", ["lost", "cost", ["most", "fist", "lost", "cost", "fish"]], 2),
    ],
  },
};
