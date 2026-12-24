# Coordinated changes and releases

A cross-package feature can land in one pull request. Change each affected
package and consumer together. Import public entry points and declare the
dependency in the consuming manifest. Keep the root workspace list in build
order, including development dependencies used by tests and generators.

## Verify the change

Run these commands at the repository root.

```sh
npm ci
npm run build
npm run test:workspace
npm run check
npm run acceptance
```

The workspace test checks local resolution and builds isolated installs from
tarballs. It covers core, core with UI, and the provider example. Run the
affected packages' installed-consumer checks as well. Test the standalone
website against packed candidates before release and the registry after release.

## Bump and stage

1. Prepare a [version bump PR](./platform-versioning.md). Merge it through
   CI and wait for the push checks on the release commit.
2. Run **Publish packages** manually on `main`. It takes the shared version
   from the manifests and selects `latest` for stable versions or `next` for
   prereleases. It packs the public workspaces once and checks for conflicts.
3. Each package stages independently. When all of them are staged, the
   workflow tags the release commit `vX.Y.Z` and ends. The tag marks what was
   staged; it does not mean that the version is public yet.
4. Wait for the entire run to succeed, including the tag, before approving
   packages. Review the version, distribution tag, commit, and tarball for
   each stage.

## Approve

Run `npm run publish:order` to see dependency groups. Approve in that order,
confirming each group is public before approving its dependents. Approval
publishes a package and requires maintainer 2FA. The workflow does not wait
for it, so there is no deadline.

```sh
npm stage list "$PACKAGE"
npm stage view "$STAGE_ID"
npm stage download "$STAGE_ID"
npm stage approve "$STAGE_ID"
```

## Recover a partial release

- Use **Re-run failed jobs** on the original run. Successful stages stay
  intact and retries reuse the prepared tarballs. An already published
  version is skipped only when both its digest and commit match.
- If a request timed out after npm accepted it, inspect the pending stage
  with the CLI. Workflow credentials cannot list pending stages. Verify it
  before approval or reject it with `npm stage reject "$STAGE_ID"` and retry.
- A different public tarball or commit is a collision. Stop, investigate,
  and prepare a new coordinated version. Never move the tag of a version
  that has a public package.
- If you reject every stage of a version, delete its tag with
  `git push origin --delete vX.Y.Z` before staging that version again from
  another commit. The tag job fails while the old tag exists.

## Trusted publishing

Each npm package trusts `askrjs/askr` and `publish.yml` for staging only.
The staging job uses the `npm` GitHub environment restricted to `main`.
For a new package without an existing trust relationship, run

```sh
npm trust github "$PACKAGE" --repo askrjs/askr --file publish.yml --environment npm --allow-stage-publish
npm trust list "$PACKAGE"
```
