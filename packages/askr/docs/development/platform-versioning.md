# Platform versioning

The public package manifests under `packages/` are the source of truth for
npm names, versions, exports and dependency ranges. The workspace root, example
harness and applications are private. All public packages share a release version.

## Preparing a synchronized release

Open a separate bump PR from current `main`. After `npm ci`, run one command
at the repository root. The increment applies once to the highest public
package version, so every package gets the same version.

| Increment | Command                                | With an explicit flag     |
| --------- | -------------------------------------- | ------------------------- |
| Patch     | `npm run bump` or `npm run bump patch` | `npm run bump -- --patch` |
| Minor     | `npm run bump minor`                   | `npm run bump -- --minor` |
| Major     | `npm run bump major`                   | `npm run bump -- --major` |

npm 12 requires the extra `--` before flags. To set an exact version, use
`npm run bump -- "$VERSION"` with a version higher than every public package,
without a leading `v`. Review the result with `git diff`.

The command updates the public manifests, records dated changelog entries,
and refreshes the lockfile. It extends internal ranges in packages, examples,
and CLI templates when the existing ranges exclude the new release. Private
workspace versions stay unchanged.

Review each changelog and adjust any compatibility floors affected by API
changes. Rerun `npm install --package-lock-only` if you edit dependencies.
Commit the changes and merge the bump PR through CI. The [release workflow](./coordinated-release.md)
reads the merged version. The bump command never stages a package or tags a commit.
