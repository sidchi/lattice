# Releasing

[← Lattice docs](README.md)

Lattice uses [Semantic Versioning](https://semver.org/) and keeps release notes in
[CHANGELOG.md](../CHANGELOG.md). A release is a tag on `main`; GitHub Actions does the rest.

1. In the PR that completes the release, bump `version` in `package.json` (and
   `package-lock.json`: `npm version 1.1.0 --no-git-tag-version`) and move the
   `[Unreleased]` notes into a dated section: `## [1.1.0] - 2027-01-15`.
2. Merge it. CI fails the PR if the new version has no dated, non-empty changelog section
   (`src/lib/release/changelog.test.ts`).
3. Tag the merged commit and push the tag:

   ```bash
   git switch main && git pull
   git tag -a v1.1.0 -m "Lattice 1.1.0"
   git push origin v1.1.0
   ```

`.github/workflows/release.yml` then checks that the tag points at a commit on `main` and
matches `package.json`, extracts that version's changelog section with
`scripts/release-notes.ts`, and publishes it as the GitHub release. Tags with a pre-release
suffix (`v1.1.0-rc.1`) are published as pre-releases.

Check the notes locally before tagging:

```bash
npx tsx scripts/release-notes.ts v1.1.0
```

`/api/health` reports the deployed version from `package.json`, so after a deploy
`curl https://<host>/api/health` confirms which release is live.

## Why tags, not "release on merge"

Merging and releasing stay separate decisions: several PRs can land between releases, and
a release is cut from a commit that already passed CI on `main`. The workflow refuses
anything that would make the release notes and the code disagree (wrong version, missing
notes, a tag off `main`) instead of publishing an empty or misleading release.
