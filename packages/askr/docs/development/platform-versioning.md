# Platform versioning

The public package manifests under `packages/` are the source of truth for
npm names, versions, exports and dependency ranges. The workspace root, example
harness and applications are private. Consolidation preserves the existing
package versions, which currently differ.

## Preparing a synchronized release

Choose one explicit version higher than every published version in the group.
Choose the increment based on the most significant public change. Applying a
relative patch increment to different starting versions preserves their differences.

Open a separate bump PR from current `main`. Run the following at the
workspace root with the exact release version, without a leading `v`.

```sh
npm ci
npm run bump -- "$VERSION"
git diff
```

The command updates the public manifests, records dated changelog entries,
and refreshes the lockfile. It extends internal ranges in packages, examples,
and CLI templates when the existing ranges exclude the new release. Private
workspace versions stay unchanged.

Review each changelog and adjust any compatibility floors affected by API
changes. Rerun `npm install --package-lock-only` if you edit dependencies.
Commit the changes and merge the bump PR through CI. The [release workflow](./coordinated-release.md)
reads the merged version. The bump command never stages a package or tags a commit.
