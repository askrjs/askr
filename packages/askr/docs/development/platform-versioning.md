# Platform versioning

The public package manifests under `packages/` are the source of truth for
npm names, versions, exports and dependency ranges. The workspace root, example
harness and applications are private. Consolidation preserves the existing
package versions, which currently differ.

## Preparing a synchronized release

Choose one explicit version higher than every published version in the group.
Choose the increment based on the most significant public change. Applying a
relative patch increment to different starting versions preserves their differences.

From the workspace root, after choosing the release version, npm can update
the public manifests together.

```sh
npm version "$VERSION" --workspace packages --no-git-tag-version --no-workspaces-update
```

Review internal dependency and peer ranges, including those in examples.
Raise a minimum when a consumer starts using a new API. Preserve compatible
ranges for consumers that still work with earlier patches. Record a dated
changelog entry in each versioned package and distinguish version-only releases
from behavior changes.

Run `npm install --package-lock-only` after updating the ranges. Review the
root lockfile for nested registry copies of workspace packages. Follow the
[coordinated release checks](./coordinated-release.md) before publishing.
