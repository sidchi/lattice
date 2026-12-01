import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { parseChangelog, releaseNotesFor, versionFromTag } from "./changelog";

const SAMPLE = `# Changelog

All notable changes to this project are documented here.

## [Unreleased]

## [1.1.0] - 2027-01-15

### Added

- Thing two.

## [1.0.0] - 2026-12-01

### Added

- Thing one.
- Thing one and a half.

## [0.9.0]

[1.1.0]: https://github.com/sidchi/lattice/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/sidchi/lattice/releases/tag/v1.0.0
`;

describe("parseChangelog", () => {
  it("splits the file into sections in order, with dates and trimmed bodies", () => {
    expect(parseChangelog(SAMPLE)).toEqual([
      { version: "Unreleased", date: undefined, body: "" },
      { version: "1.1.0", date: "2027-01-15", body: "### Added\n\n- Thing two." },
      {
        version: "1.0.0",
        date: "2026-12-01",
        body: "### Added\n\n- Thing one.\n- Thing one and a half.",
      },
      // The link reference definitions after the last heading are not part of its body.
      { version: "0.9.0", date: undefined, body: "" },
    ]);
  });

  it("ignores the preamble and handles CRLF line endings", () => {
    const sections = parseChangelog("# Changelog\r\nIntro\r\n## [2.0.0] - 2027-02-02\r\n- x\r\n");
    expect(sections).toEqual([{ version: "2.0.0", date: "2027-02-02", body: "- x" }]);
  });

  it("does not treat deeper headings as sections", () => {
    expect(parseChangelog("## [1.0.0] - 2026-12-01\n### [Not a version]\n- y")).toHaveLength(1);
  });
});

describe("versionFromTag", () => {
  it.each([
    ["v1.0.0", "1.0.0"],
    ["1.0.0", "1.0.0"],
    ["v2.10.3-rc.1", "2.10.3-rc.1"],
  ])("%s → %s", (tag, version) => {
    expect(versionFromTag(tag)).toBe(version);
  });

  it.each(["v1.0", "latest", "v1.0.0+build.5", "release-1.0.0", ""])("rejects %j", (tag) => {
    expect(() => versionFromTag(tag)).toThrow(/is not a release tag/);
  });
});

describe("releaseNotesFor", () => {
  it("returns the body of the matching section", () => {
    expect(releaseNotesFor("v1.0.0", SAMPLE, "1.0.0")).toBe(
      "### Added\n\n- Thing one.\n- Thing one and a half.",
    );
  });

  it("refuses a tag that doesn't match package.json", () => {
    expect(() => releaseNotesFor("v1.1.0", SAMPLE, "1.0.0")).toThrow(
      "Tag v1.1.0 does not match package.json version 1.0.0",
    );
  });

  it("refuses a version with no section, no date or no notes", () => {
    expect(() => releaseNotesFor("v3.0.0", SAMPLE, "3.0.0")).toThrow('no "## [3.0.0]" section');
    expect(() => releaseNotesFor("v0.9.0", "## [0.9.0]\n- x", "0.9.0")).toThrow(
      "needs a release date",
    );
    expect(() =>
      releaseNotesFor("v0.9.0", SAMPLE.replace("## [0.9.0]", "## [0.9.0] - 2026-01-01"), "0.9.0"),
    ).toThrow("is empty");
  });
});

describe("the repository's own CHANGELOG.md", () => {
  const root = path.resolve(__dirname, "../../..");
  const changelog = readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    version: string;
  };

  it("has release notes for the current package.json version", () => {
    // Fails a version bump that forgot its changelog entry, before anyone pushes the tag.
    expect(releaseNotesFor(`v${version}`, changelog, version)).toMatch(/\S/);
  });

  it("lists versions newest first", () => {
    const released = parseChangelog(changelog).filter((section) => section.date);
    const dates = released.map((section) => section.date ?? "");
    expect(dates).toEqual([...dates].sort().reverse());
  });
});
