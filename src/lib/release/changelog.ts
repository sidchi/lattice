/**
 * Reads release notes out of CHANGELOG.md (Keep a Changelog format).
 *
 * The release workflow publishes the section for the pushed tag as the GitHub release body,
 * and a unit test checks that the version in package.json always has a section, so a version
 * bump without release notes fails CI instead of producing an empty release.
 */

/** `## [1.0.0] - 2026-12-01`, `## [1.0.0]` or `## [Unreleased]`. */
const SECTION_HEADING = /^## \[([^\]]+)\](?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/;

/** Strict `MAJOR.MINOR.PATCH` with an optional pre-release, no build metadata. */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export type ChangelogSection = {
  version: string;
  /** ISO date from the heading; undefined for `[Unreleased]`. */
  date?: string;
  /** Markdown between this heading and the next one, trimmed. */
  body: string;
};

/** Splits a changelog into its `## [version]` sections, in file order. */
export function parseChangelog(markdown: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let current: { version: string; date?: string; lines: string[] } | undefined;

  const flush = () => {
    if (current) {
      sections.push({
        version: current.version,
        date: current.date,
        body: current.lines.join("\n").trim(),
      });
    }
  };

  for (const line of markdown.split(/\r?\n/)) {
    const heading = SECTION_HEADING.exec(line);
    if (heading) {
      flush();
      current = { version: heading[1], date: heading[2], lines: [] };
    } else if (/^\[[^\]]+\]:\s/.test(line)) {
      // Link reference definitions at the bottom (`[1.0.0]: https://…`) belong to no section.
      continue;
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return sections;
}

/** `v1.2.3` or `1.2.3` → `1.2.3`; anything that isn't a semantic version throws. */
export function versionFromTag(tag: string): string {
  const version = tag.startsWith("v") ? tag.slice(1) : tag;
  if (!SEMVER.test(version)) {
    throw new Error(`"${tag}" is not a release tag. Expected vMAJOR.MINOR.PATCH, e.g. v1.0.0.`);
  }
  return version;
}

/**
 * Release notes for `tag`. Throws with an actionable message when the tag doesn't match the
 * package version (a tag pushed from the wrong commit), or when the changelog has no dated,
 * non-empty section for it.
 */
export function releaseNotesFor(tag: string, changelog: string, packageVersion: string): string {
  const version = versionFromTag(tag);
  if (version !== packageVersion) {
    throw new Error(
      `Tag ${tag} does not match package.json version ${packageVersion}. ` +
        "Bump the version and add a CHANGELOG entry in the same PR, then tag that commit.",
    );
  }

  const section = parseChangelog(changelog).find((candidate) => candidate.version === version);
  if (!section) {
    throw new Error(`CHANGELOG.md has no "## [${version}]" section.`);
  }
  if (!section.date) {
    throw new Error(
      `CHANGELOG.md section [${version}] needs a release date: "## [${version}] - YYYY-MM-DD".`,
    );
  }
  if (!section.body) {
    throw new Error(`CHANGELOG.md section [${version}] is empty.`);
  }
  return section.body;
}
