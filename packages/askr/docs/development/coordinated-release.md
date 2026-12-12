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

Publishing spans multiple npm operations. The repository's existing workflows
still target the previous layout. Keep publication paused until the workspace
release workflow and package-specific publisher settings have been verified.

The historical [0.5.0 readiness review](./0.5.0-readiness.md) records the
earlier release process and its outstanding acceptance criteria.
