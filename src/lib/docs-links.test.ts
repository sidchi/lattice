import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The README and docs/ link to each other, to source files and to screenshots. These tests
 * keep those links from rotting when files move: every relative link must resolve to a file,
 * and every `#anchor` into a Markdown file must match one of its headings.
 */
const root = path.resolve(__dirname, "../..");
const markdownFiles = [
  "README.md",
  "CHANGELOG.md",
  "ROADMAP.md",
  ...readdirSync(path.join(root, "docs"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/${name}`),
];

/** GitHub's heading anchor: lowercase, punctuation dropped, spaces to hyphens. */
function githubSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

function withoutCode(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
}

function relativeLinks(markdown: string): string[] {
  const links = [...withoutCode(markdown).matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)].map(
    (match) => match[1],
  );
  return links.filter((target) => !/^[a-z]+:/i.test(target));
}

function anchors(file: string): Set<string> {
  const headings = withoutCode(readFileSync(file, "utf8")).match(/^#{1,6} .+$/gm) ?? [];
  return new Set(headings.map((heading) => githubSlug(heading.replace(/^#+ /, ""))));
}

describe("githubSlug", () => {
  it.each([
    ["Production: Postgres on Vercel", "production-postgres-on-vercel"],
    ["End-to-end tests and accessibility", "end-to-end-tests-and-accessibility"],
    ['Why tags, not "release on merge"', "why-tags-not-release-on-merge"],
  ])("%s → %s", (heading, slug) => {
    expect(githubSlug(heading)).toBe(slug);
  });
});

describe.each(markdownFiles)("links in %s", (file) => {
  const absolute = path.join(root, file);
  const links = relativeLinks(readFileSync(absolute, "utf8"));

  it("resolve to files and headings that exist", () => {
    const broken = links.filter((link) => {
      const [target, anchor] = link.split("#");
      const resolved = target ? path.resolve(path.dirname(absolute), target) : absolute;
      if (!existsSync(resolved)) return true;
      return Boolean(anchor) && resolved.endsWith(".md") && !anchors(resolved).has(anchor);
    });
    expect(broken).toEqual([]);
  });
});
