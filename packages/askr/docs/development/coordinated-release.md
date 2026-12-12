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

## Prepare a release

Use the [versioning guide](./platform-versioning.md) and include migration
notes for breaking changes. Record the candidate commit and tarball digests.
Review the order from the repository root.

```sh
npm run publish:order
```

The command groups public packages by runtime and peer dependencies, including
optional peers. Development dependencies affect build order only. Packages in
one group can publish in parallel. Confirm that every required version is
available before starting a dependent group. If publication stops partway,
verify versions and digests already on npm before resuming.

## Stage and approve

Run **Publish packages** manually on `main` after the push CI run for that
commit succeeds. Enter the exact coordinated version and choose `latest` for
stable releases or `next` for previews. The workflow builds once, runs a dry
run for every public package, then stages them in npm. It skips package
lifecycle scripts to reuse that build. Private examples stay out of the release.

Configure each npm package to trust the GitHub repository `askrjs/askr`,
workflow `publish.yml`, with only the staged publishing permission. The job
uses the `npm` GitHub environment restricted to `main`. For a new package
without an existing trust relationship, use the npm CLI.

```sh
npm trust github "$PACKAGE" --repo askrjs/askr --file publish.yml --environment npm --allow-stage-publish
npm trust list "$PACKAGE"
```

Staging and approval are separate per package. Review the staged version,
distribution tag, and tarball for each package. Approve in dependency order
with maintainer 2FA. Approval publishes the version publicly.

```sh
npm stage list "$PACKAGE"
npm stage view "$STAGE_ID"
npm stage download "$STAGE_ID"
npm stage approve "$STAGE_ID"
```

If a run stops partway, check existing stages before retrying. npm reserves
each staged version. Reject an incorrect or incomplete candidate with
`npm stage reject "$STAGE_ID"` before restaging that version.

## Tag the release

The second job waits up to 30 minutes for every public package at the
requested version. It checks each npm `gitHead` against the workflow commit
before pushing one `vX.Y.Z` tag. If approval takes longer, finish approving
on npm and rerun only the failed tag job. A mismatched commit requires
investigation. Never move an existing release tag.

The historical [0.5.0 readiness review](./0.5.0-readiness.md) records the
earlier release process and its outstanding acceptance criteria.
