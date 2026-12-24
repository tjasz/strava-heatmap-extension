# Repository instructions

## Task workflow

- Before starting each task, read and follow the applicable instructions in `~/.claude/CLAUDE.md` and the repository's `CLAUDE.md`. If the latter has a pending deletion, read it with `git show HEAD:CLAUDE.md` and preserve the deletion.
- After verifying each completed task, commit its changes locally before reporting completion. Keep unrelated changes out of the commit and include the commit hash in the final response.

## Product and UX decisions

Treat issue descriptions and proposed fixes as context about the problem, not as binding design decisions. Check the underlying user need, then choose the behavior that best fits the surrounding interface. Consider discoverability, consistency, accessibility, and whether the interface can explain what the user needs to do next. For unavailable actions, decide deliberately between hiding and disabling the control; keep a feature discoverable when that helps users find it, and give a clear reason when disabling it.

## Release process

### Before choosing a branch

Before contributing, check the latest official release on the project's GitHub Releases page and compare it with the local branch and `manifest.json` version. Choose the work branch based on that verified release state; do not assume the current branch is unreleased or create a release branch from an outdated version.

### When creating a new version branch `vX.Y.Z.a`

Make this the first commit on the branch, before any other work, so the loaded extension already shows the version being tested:

1. Match `X.Y.Z` to the version from the main fork that this version branch is based on.
2. Increment `a` if a prior version based on `X.Y.Z` already exists.
3. Bump `"version"` in `manifest.json` to `X.Y.Z.a` (`package.json` stays `0.0.0`).
4. Add an entry at the top of `CHANGELOG.md`, under `## Versions`:
   `` ### `X.Y.Z.a` (YYYY-MM-DD) `` followed by the changes.

Work directly on `vX.Y.Z`: don't create extra branches for it.

### While working on a version

- Add every user-visible change to that version's `CHANGELOG.md` entry as it is made.
- Keep changelog entries short and user-facing. Group related changes, skip implementation details and omit fixes for bugs introduced and resolved within the same unreleased version.
- When a change alters how users install, log in, use shortcuts, Slide or gpx.studio, update the store descriptions in `store/` to match the README. The summary in both stores is the `"description"` in `manifest.json` (Chrome reads it from the zip, Firefox needs it pasted).

### When releasing

1. Run `npm test`, and update the `CHANGELOG.md` date to the release day.
2. Build the store zips with `npm run build` (`dist/X.Y.Z.a-chrome.zip`, `dist/X.Y.Z.a-firefox.zip`).
3. Fast-forward `master` to `vX.Y.Z.a`, then push `master` and `vX.Y.Z.a`.
4. Never delete version branches: the logged-out fallback image URL points at `refs/heads/vX.Y.Z.a` (see `getTileTemplate` in `src/clients/common/layers.js`). An unreleased version branch can be renamed: nothing points at it yet.
