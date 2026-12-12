# Development: Release

See [coordinated releases](./coordinated-release.md) for the current workspace.
The workflow details below describe the previous single-package repository.

## Versioning

Askr packages follow semantic versioning.

| Change type                  | Version bump |
| ---------------------------- | ------------ |
| Breaking API change          | Major        |
| New feature, backward-compat | Minor        |
| Bug fix, internal change     | Patch        |

## Release workflow

Packages are published to npm under the `@askrjs` scope.

The release flow is split across dedicated workflows:

- `.github/workflows/ci.yml`: Ubuntu checks on `main`, including
  lint, build, public type contracts, unit/jsdom tests, a packed clean-consumer
  smoke test, and Chromium integration coverage.
- `.github/workflows/matrix.yml`: the same checks on Ubuntu, Windows, and macOS
  for pull requests to `main` and pushes to `main`.
- `.github/workflows/quality.yml`: PR and scheduled replayable lifecycle sequences
  plus Chromium and Firefox on Linux and WebKit on macOS. Failed runs retain
  browser reports and seed-trace artifacts.
- `.github/workflows/publish.yml`: manual release workflow. It requires a
  successful push CI run for the selected `main` commit. It builds and validates
  the npm archive, verifies any existing tag against that commit, and publishes
  the archive with npm Trusted Publishing.
- `.github/workflows/bench.yml`: manual benchmark runner for stable and browser
  perf lanes. It captures three repetitions on one pinned host, raw tier JSON,
  and commit/OS/architecture/CPU/Node context. The tracked tier benchmark files
  and `docs/benchmarks/performance-targets.md` define the maintained contract.
  With Vitest 5, capture JSON with `--reporter=json --outputFile.json=<path>`
  alongside the default reporter. Measurements live under
  `testResults[].assertionResults[].benchmarks[].tasks[]`; latency statistics
  include `mean`, `p50`, and `samplesCount`. The removed `--outputJson` flag
  and the Vitest 4 report shape are no longer supported.
- `prepack`: always rebuilds package artifacts before npm creates a tarball.
- `prepublishOnly`: runs `npm run check` when publishing from a checkout. Hosted
  publishing reuses CI and publishes the prepared archive directly.
- The packed consumer and development checks run on the current LTS toolchain,
  which must satisfy the package's declared Node.js engine.

The packed consumer contract imports every exported subpath from a fresh ESM
install, verifies the matching emitted declaration files, runs a minimal
runtime/SSR render and rejects source maps in the
tarball. It removes `dist` before rebuilding, so the check cannot pass against
stale artifacts. Local and CI builds retain maps for debugging; npm packages do
not.

`npm run test:installed` also runs the frozen public type examples and consumer
behavior fixtures against the installed tarball. PR CI checks scheduler/host
configuration, lifecycle ordering, hydration adoption, navigation cancellation,
and server execution without browser globals from that package boundary.

Core changes also qualify packed artifacts in isolated sibling
checkouts. Record each consumer commit, its original installed baseline, the
candidate tarball digest, dependency resolution, and build/type/test results.
Install the candidate throughout the consumer dependency tree; a successful
check against a nested registry copy is not candidate evidence. Keep sibling
source checkouts unchanged. Generate SPA, SSR, and SSG applications using a
packed CLI and run their complete `check` commands with the candidate installed.
SSG qualification also verifies the generated sitemap, robots file, and manifest.
This qualification does not publish a package or require a version change.

The intended happy path is:

1. Open a release pull request to `main` with the version, lockfile, and
   changelog updates.
2. Merge the release pull request after its checks pass. Wait for CI on the
   resulting `main` commit.
3. Run `publish.yml` manually from `main`.
4. Confirm that `v<version>` and the published npm version match the release
   commit.

## Pre-release checklist

- Full release gate passes: `npm run release:verify`
- Critical runtime coverage passes: `npm run test:coverage` (also included in
  the release gate). See [runtime coverage and hardening](./runtime-coverage.md)
  for measured directory floors, supported environments and source reports.
- Before every package release, inspect current assertions and probe a deeper
  adjacent public or internal contract boundary than the previous release.
  Record the scenarios, exact commands and outcomes, including focused no-defect
  results. Keep a minimal reproducer and regression test for each confirmed
  defect; fix it or record an explicit, evidence-backed release deferral in the
  [release-wide hardening gate](https://github.com/askrjs/askr/issues/747).
- Tarball inspection passes: `npm pack --dry-run --json` contains no `.map`
  files and includes JavaScript plus declaration artifacts for every export.
- CHANGELOG updated when the release needs notes
- Version bumped in `package.json`
- Do not create a tag or publish until every local and workflow gate is green.

## Failure recovery

Use the smallest recovery step that matches the failure point.

### CI failures

- Fix the code or workflow issue.
- Rerun the failed push CI run. Dispatch `publish.yml` after it succeeds.

### Tag failures

- If tag creation failed before the tag was pushed, rerun `publish.yml`.
- If the tag already exists, `publish.yml` reuses it only if it points to the
  same verified commit.

### Publish failures

- First check whether npm already received the version.
- If the version was not published, rerun the failed publish job.
- If npm did publish the version, do not retry the same version. npm versions are immutable. Bump `package.json` to a new version and start a new publish cycle.

The main footgun is partial success after npm accepts the version. GitHub can
report a failed workflow even though npm already owns that version, so check npm
before retrying publish.

## See also

- [Coordinated release](./coordinated-release.md)
- [Repo structure](./repo-structure.md)
- [Contributing](../../../../CONTRIBUTING.md)
