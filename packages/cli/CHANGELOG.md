# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.9.2] - 2026-12-31

- Align the package version with the coordinated Askr release.

## [0.9.1] - 2026-12-27

- Align the package version with the coordinated Askr release.

## [0.9.0] - 2026-12-24

### Changed

- `askr generate` compiles a `pattern` with the regular expression `u` flag, as
  `@askrjs/schema` now does, so update them together. It stops with the location
  of a pattern that the flag rejects, such as one with `\-` outside a class;
  remove the needless escape in the document.

### Fixed

- `askr skills review` no longer stops on a large lockfile. It does not read the
  lockfiles of a project.
- `askr docs check` and `docs snapshot` fail when they find no declaration file,
  instead of passing with 0 symbols; build the package first. They also read the
  `types` or `typings` field of a package whose `exports` names no types.
- `askr ssg` keeps the `Sitemap:` lines of other sitemaps in `robots.txt`, and
  publishes a route such as `/tag:news` instead of failing. After a change of
  `siteUrl`, one incremental build over output of 0.8.0 or earlier, which
  recorded no address, leaves the old line; a full build removes it.
- `askr generate` no longer deletes files that you added to the output
  directory. It now stops and names them; move them elsewhere and run it again.
  `.DS_Store`, `Thumbs.db` and Git files are kept.
- `askr generate` no longer reports a name collision for schemas whose names differ
  only in letters of another script than Latin; their types keep those letters. Types for schemas and
  operations named like this may be renamed.
- `askr generate` accepts `discriminator`, which beside `oneOf` picks the member
  by its tag and stops generation where it cannot tell members apart, `externalDocs`, `type: object`
  beside `allOf`, and `application/octet-stream` content without a schema, which
  it types as `ArrayBuffer`. An `application/octet-stream` request now sends that
  content type, and validators no longer fail a `no-useless-spread` lint.
- `askr add page --force` replaces a page that is already registered instead of
  failing with "already registered".
- `askr create` fails and names the missing arguments when standard input ends
  before its questions are answered, as with `< /dev/null`, instead of exiting
  with code 0 having created nothing.
- `askr add database`, `askr docs check` and `docs snapshot` read a
  `package.json` that starts with a byte-order mark, and `askr add auth` reads
  starter files that have one. The files that are written keep the mark.
- `askr generate` types an `application/octet-stream` response with a schema,
  such as `format: binary`, as the `ArrayBuffer` that the client returns, not as
  `string`. Code that used it as a string no longer type-checks.
- `askr generate` names the file and the pointer when a reference outside
  `components/schemas` leads back to itself, such as an external schema file
  that uses `$ref: "#"`, and says where a recursive schema has to be.
- `askr ssg` refuses a full build into a generated site that holds a `.git`. It
  replaced the directory and deleted the repository. Build into a separate
  directory, or pass `--incremental`.
- `askr add auth` no longer refuses a project whose dependency versions in
  `package.json` differ from the starter's, and keeps them and the file's
  indentation. The packages that it adds take the range of `@askrjs/askr`
  without its patch versions. It still refuses a changed `build` or `preview`
  script.
- `askr add auth` in a StartKit project stops, and names the file, when your own
  code still uses a demo session export of `src/lib/mock-data.ts` that it would
  remove.
- `askr add` keeps the CRLF line endings of the files it changes, and `add auth`
  no longer takes a CRLF checkout of a starter for a changed one.
- With `sitemap: false`, `askr ssg` no longer removes hand-written `Sitemap:`
  lines of other hosts or paths from `robots.txt` in output of an earlier CLI.
  Without `siteUrl` it keeps that CLI's own line too.
- `askr generate` no longer slows down quadratically with the number of members
  of a `oneOf` that uses a format it does not check. 4,000 members took over half
  a minute. Recursive members that differ only deep inside are still compared one
  by one. The output is unchanged.

## [0.8.0] - 2026-12-23

### Changed

- Create projects with Vite+ 1.11.1, TypeScript 7.1 and jsdom 31.3.
- Refresh the `js-yaml`, `minimatch` and `tsx` dependencies.

### Fixed

- `askr generate` no longer fails on the `uri-reference` format of the `Problem`
  schema that `@askrjs/server` adds to every document. The generated client
  checks that format, so update `@askrjs/schema` together with the CLI. Some
  documents that the server writes are still rejected: cookie parameters, `2XX`
  response keys, and media types other than JSON, text, URL-encoded, multipart
  and `application/octet-stream`.
- `askr generate` accepts `schema.allOf` of objects that reject unknown keys,
  which the server writes with `unevaluatedProperties: false`. The client still
  rejects a key that no member declares.
- `askr generate` accepts, in an `allOf` with `unevaluatedProperties: false`, a
  `oneOf` or `anyOf` of objects and `null` whose objects set
  `additionalProperties`. Such an `allOf` still rejects `null` when every member
  would accept it.
- `askr generate` no longer writes a client that fails to type-check for some
  recursive schemas with `additionalProperties`. It type-checks the types of a
  document that refers to itself, which takes a little longer, and where
  TypeScript cannot resolve an index signature writes it as a union of the
  `additionalProperties` type and the property types. Other output is unchanged.
  `exactOptionalPropertyTypes` is not checked. It warns about signatures that
  TypeScript 6 cannot resolve either way, and writes them as before.
- `askr generate` accepts `{}` and types it as `unknown`.
- `askr generate` accepts an `operationId` such as `users.list` and names the
  client method `usersList`. Two ids that would get the same name are an error.
- `askr generate` accepts keywords such as `minLength` beside a type array of one
  type and `null`, and applies them to values that are not `null`.
- An `enum` or `const` that does not list `null`, beside a type array that does,
  now gives a client that rejects `null` instead of an error.
- `askr generate` rejects an empty `oneOf`, `anyOf` or `allOf` and names where it
  is, instead of writing a client that does not work.
- Generated clients no longer fail `noUnusedLocals` on types declared for nested
  objects with index signatures. `api.ts` and group modules now export those type
  declarations; the `export` keyword on them is the only change to the output.
- A format never stops `askr generate`. An unknown string or numeric format,
  `contentEncoding` and `contentMediaType` are left unchecked, with one warning
  for each different value. `int32`, `int64`, `float` and `double` are accepted
  without one. `oneOf` branches that differ only in these are validated as
  `anyOf`.
- `askr generate` accepts operations that only redirect. They are left out of the
  client and named in one warning.
- `askr generate` accepts a `pattern` that `@askrjs/schema` accepts but that is
  invalid with the regular expression `u` flag.
- Stop `askr ssg`, `askr create` and `askr generate` from publishing folders
  that only their owner can read. A new folder now follows the umask, and an
  existing one keeps its group and mode, so change the mode once on a folder that 0.7.0
  left owner-only. A new `askr ssg` output also needs the matching
  `@askrjs/askr` update.
- `askr ssg` no longer replaces a folder it did not generate. When `--output` is
  not empty and holds no earlier generated site, such as `./src`, `./docs` or a
  client build, it exits with an error and changes nothing. Choose another
  folder, or empty that one. A folder holding only `.gitkeep`, `.keep` or
  `.DS_Store` counts as empty. Output from 0.7.0 is recognized. A `gh-pages`
  checkout holding only `.git` or `CNAME` is refused; build elsewhere and copy
  the site there.
- `askr add action` adds to `src/server/action-registry.ts` and
  `src/action-authorizations.ts` instead of rewriting them, so hand-written code
  survives. It registers only the named action. When a file cannot be edited
  safely, including when the action is authorized on another route, it writes
  nothing and prints the manual steps. It no longer overwrites an existing action
  test without `--force`.
- Output longer than a pipe's buffer, such as a large `--json` report, is no
  longer cut off when a command is piped. Commands also exit normally when the
  reader of a pipe stops early. A database command that fails prints its message
  instead of a stack trace.
- `askr create --auth` and `askr add auth` produce projects that pass their own
  checks. StartKit projects no longer fail to build, and SPA projects no longer
  fail lint and tests. If the starter no longer contains something the auth
  wiring has to change, the command now stops and writes nothing instead of
  skipping that change.
  Projects that 0.7.0 already created with auth are not repaired: in a StartKit
  project, import `sessionAuth` in `src/router.tsx` from `./auth/client`.
- Pages from `askr add page` typecheck and build. They use valid `gap` values,
  show braces in `--title` and `--route` as text, and get a distinct component
  name when the route file already uses theirs, as with `ops-log` and `ops/log`.
- `askr update` writes the newest non-breaking release when a newer major
  exists, instead of writing nothing, and still reports the major. `outdated`
  previews the same rows. `update` and `upgrade` no longer choose a prerelease or
  a deprecated release unless the dist-tag or the declared range names it.
- The peer search in `update`, `outdated` and `upgrade` upgrades large
  compatible sets instead of giving up on small ones. When it does run out of
  budget, it applies the best compatible set found and says a newer one may
  exist. It now advances as many dependencies as it can before preferring newer
  versions by package name, keeps the peer ranges of local workspaces satisfied,
  and reports a dependency that is ahead of its dist-tag as current.
- `update` and `upgrade` only assume versions that npm would install for the
  specification left in `package.json`. A package that needs an older peer than
  that is reported as `manual` instead of being written. A `||` range no longer
  loses or lowers its highest clause, and skipped deprecated or prerelease
  versions are named.
- A registry package's ordinary `dependencies` no longer hold it back. An exactly
  pinned dependency is still matched to the version the chosen packages depend
  on, where peers allow.
- `askr upgrade --force` writes the same targets as before, and now says when npm
  would install a different version for a range it writes.
- A client generated from a document without component schemas or without
  operations now type-checks through its `index.ts`.
- A schema with declared properties and an `additionalProperties` schema of a
  different type now type-checks. Where a property does not fit, the index
  signature also lists the property types. Some recursive schemas of this kind
  still do not type-check, as before, or reject a valid value.
  `additionalProperties: {}` means the same as `true`.
- The `oneOf`, `anyOf` and other unions inside an `allOf` are parenthesized, so
  the type requires every member of the `allOf`.
- Generated clients type-check when names collide. An operation type that would
  repeat a schema name or another operation's type gets a numbered suffix, such as
  `CreateUserBody_2`, and schemas named `Array` or `ClientOptions` keep their names.
- `askr generate` now reports a schema that refers only to itself, and a reference
  that points to nothing, instead of writing code that does not compile. A
  reference to part of a component schema, such as
  `#/components/schemas/User/properties/name`, gets that part's type.
- A component schema that only refers to an external schema of the same name now
  gets that schema, instead of `export type User = User`. External schemas are no
  longer lost when only component schemas refer to them, and an external file may
  refer back into the root document.
- An external schema is no longer replaced by a different root schema of the same
  name. It gets a numbered name, such as `User2`. An identical copy still uses the
  root schema.

## [0.7.0] - 2026-12-12

### Breaking changes

- Require Node.js 26 or later for the CLI and all generated projects.
- Install agent skills with `gh skill install askrjs/askr`. The CLI no longer
  bundles skills or supports `skills install`, `list`, `status`, or `sync`.
  Remove `--no-skills` from create scripts. Scaffolds still recommend skills
  and `askr skills review` remains available offline.

### Fixed

- Keep existing database dependency versions when scaffolding and allow the
  current ORM release and its PostgreSQL peers in new projects.
- Require Askr `^0.5.2 || ^0.7.0` in all starters so deferred rendering
  preserves the active theme and locale.

## [0.6.0] - 2026-12-07

### Breaking changes

- Move Askr linting to Vite+ via `@askrjs/lint`. Replace `askr analyze` with
  `vp lint` and `askr repair` with `vp lint --fix`. Use `vp env doctor node`
  for toolchain diagnostics and `askr skills status` for bundled skill drift.
- Replace `askr check` with the generated project's `vp run check` task. Add
  `askr database validate` to the task in projects that use Askr ORM.

### Fixed

- Update `minimatch` to 11.0.10 to resolve GHSA-3924-r96c-gp9w.

## [0.5.3] - 2026-11-28

### Added

- Generate tree-shakeable OpenAPI adapter groups with `x-adapter-group`, including
  each group's JSON validators and a direct client import.

## [0.5.2] - 2026-11-28

### Added

- Generate directional OpenAPI schema types and executable JSON validators.

## [0.5.1] - 2026-11-02

### Fixed

- Resolve imported Askr analyzer APIs by TypeScript symbol identity and follow
  statically named resource loaders and requests when checking cancellation.
- Keep generated page and action source valid for numeric, reserved, and
  user-supplied route names. Refuse generated writes through symlinked paths,
  and ignore commented-out environment assignments when adding database config.
- Serialize incremental SSG snapshots under the output lock and refuse to
  publish when another build changes the output during generation.
- Update the CLI's direct minimatch dependency to patched 11.0.4 and resolve
  the CLI project dependency graph to patched glob 14.0.3.

### Changed

- Move CLI tooling and starter templates to Vite+ 1.4 and refresh compatible
  dependencies.

## [0.5.0] - 2026-10-12

### Added

- Generate Auth0, Microsoft, Google and Apple provider sessions with
  `askr create --auth` and `askr add auth`, using explicit HTTPS origins
  and typed client bindings.

- Add opt-in `askr/route-access-policy` analysis for exact protected registry
  file/export identities. Warn when a statically known leaf has no native
  `auth` requirement or non-empty `policies`, including inherited access.

- Extend `askr/data-cancellation` to canonical typed Fetch clients and ad hoc request functions, checking each request against its own operation signal while preserving unknown/spread inputs and warning severity.

### Breaking

- Retain only `SitemapConfig` and `SsgOutputReportConfig` from the SSG type
  entrypoint. Derive supporting configuration shapes from those owners. Generated
  report implementation types are private; the documented JSON artifact remains.
  See [all eleven export decisions and migration notes](docs/0.5.0-api.md).

### Fixed

- Wire generated provider servers to the configured HTTPS origin and canonical
  host, include Node types in generated provider projects, and serve built assets
  from the production directory while excluding server bundles and Vite manifests.

- Dispose rejected or redirected OpenAPI response bodies, including header
  validation and redirect-limit failures. Stop streaming unused bodies after
  reporting an error. Keep normal complete responses and load limits unchanged.
- Keep lock preflight errors separate from rename contention so a denied
  observation cannot silently admit a transaction. Preserve the existing
  bounded retry for Windows lock observations and propagate other failures.

- Retry a denied lock-directory scan during Windows publication handoff within
  the existing wait bound. Also retry denied owner-record reads and lock
  observations while a prior owner removes them. Retain the native error when
  denial persists and preserve the owner. Avoid rejecting contenders during
  normal lock handoff.

- Prepare file and directory locks with unique owner records before publishing
  them. Recover only the observed dead owner so delayed stale-lock recovery
  cannot delete a successor's lock and allow overlapping updates. Preserve
  ambiguous lock contents and junctions; report failed private-stage cleanup.

- Publish generated OpenAPI clients through the same recoverable directory
  swap as other commands. Keep complete published output when backup cleanup
  fails, clean partial stages, and report retained stages after cleanup failure.
  Recheck project destination ownership under the publication lock so concurrent
  creates cannot replace each other's projects or unrelated files. Print project
  creation success only after publication completes.

- Record directory publication before moving the original tree. Recover an
  interrupted create, skills or SSG swap before the next locked operation;
  finish failed backup cleanup on retry. Reject file and symbolic-link targets,
  preserve permission errors, and retain ambiguous recovery trees for inspection.

- Save original file copies before replacing any files, retain copies that cannot
  be restored, and report recovery paths. Manifest edits use the shared guarded
  writer so unrelated edits made after planning are preserved. Clean partial
  staging writes, reject filesystem permission errors, and preserve existing
  POSIX permission bits while respecting the umask for new files.

- Reuse the syntax-fact index's node order across analyzer rules instead of
  repeatedly walking each syntax tree. Preserve diagnostics, source fixes and
  fresh bindings when a file changes, with the existing benchmark budgets.

- Compile analyzer exclusions once per workspace and reuse the existing syntax
  call index when collecting state declarations, preserving the matcher and
  diagnostic contracts without increasing benchmark budgets.

- Generate starter-kit icon prop types from the owning core icon entrypoint,
  preparing templates for the Lucide 0.5 public helper/type contraction.

- Wire the analyzer budget reporter into benchmark mode, initialize benchmark
  fixtures through global setup, and reject failed, missing, non-finite, or
  sample-free measurements. Fixture assertion failures now fail the benchmark
  command instead of yielding a successful `NaN` comparison.
- Retain the analyzer's strict local performance targets and establish a
  measured GitHub-hosted Ubuntu envelope against the pre-fix implementation.
- Refresh `http-cache-semantics` to 4.3.0 and `source-map-js` to 1.2.2 within
  their existing dependency ranges; the clean-install dependency audit is clear.
- Consolidate the analyzer's `askr/no-hardcoded-theme-token` documentation into
  one entry covering token and color policies
  ([#166](https://github.com/askrjs/askr-cli/issues/166)).
- Recognize plural test filenames, test directories, module extensions, and
  Windows paths when exempting color fixtures. Other analyzer rules still run
  in those files ([#167](https://github.com/askrjs/askr-cli/issues/167)).
- Follow synchronous workspace registry factories and imported callback helpers
  without treating unresolved callable arguments as definite violations. Keep
  timer and event callbacks outside registry ownership, and resolve local source
  imports through symlinked project paths
  ([#168](https://github.com/askrjs/askr-cli/issues/168)).
- `askr outdated`, `askr update`, and `askr upgrade` no longer crash with
  `ERR_UNSUPPORTED_DIR_IMPORT` when loading npm configuration under Node ESM
  ([#150](https://github.com/askrjs/askr-cli/issues/150)).
- Concurrent `askr skills sync` runs against the same project no longer fail
  intermittently on Windows. The live `skills/` tree is now copied, updated, and
  swapped under a single directory lock, and the swap retries transient
  `EPERM`/`EBUSY`/`EACCES` rename errors. Concurrent `askr skills install`
  runs without `--force` now admit exactly one install into an empty target
  ([#153](https://github.com/askrjs/askr-cli/issues/153)).
- `askr ssg --incremental` copies the live output folder into its staging
  folder under the directory lock, so concurrent incremental builds into one
  folder can no longer stage from a half-swapped tree or race the final swap.
  The lock is held only for the copy, not for site generation
  ([#155](https://github.com/askrjs/askr-cli/issues/155)).

## [0.4.0] - 2026-09-28

### Changed

- Align CLI dependencies, starter templates, and generated database dependencies with the AskrJS 0.4 release.

## [0.3.0] - 2026-09-11

### Changed

- Prepare the coordinated breaking AskrJS 0.3.0 release and move the packed Askr peer-floor qualification to 0.3.0.

### Removed

- **Breaking:** `askr ssg` no longer accepts a `routes` array as a config route
  source. Configs must export a `registry`.
- **Breaking:** removed the deprecated `force` option from the update planner.
  Pass `mode: "upgrade"` instead.

## [0.2.3] - 2026-08-28

### Fixed

- Follow state getter and setter symbol identity across every state-sensitive analyzer rule, preserving same-named bindings in nested and sibling scopes.
- Accept state and derived accessors passed deliberately to imported `watch()` sources and callable adapter properties.

### Changed

- Update `js-yaml` from 5.4.0 to 5.4.1 and refresh the validated AskrJS patch release set.

## [0.2.2] - 2026-08-25

### Fixed

- Make `askr update` solve direct dependency constraints alongside peer constraints, holding back incompatible candidates with an explicit JSON-plan reason.
- Preserve public peer dependency floors when the selected release already satisfies the supported range.

## [0.2.1] - 2026-08-23

### Added

- Add analyzer diagnostics for per-call styling of theme-owned floating layers and conflicting class-versus-prop flex layout on `Block`.

### Changed

- Let the startkit's dialog and alert-dialog content use the complete default theme styling without call-site layout classes.
- Remove conflicting `Block` layout props from SPA template grids whose CSS classes already own grid alignment and gaps.
- Refresh eligible AskrJS, runtime, and development-tool dependency ranges with `askr update`.

## [0.2.0] - 2026-08-16

### Changed

- Establish the coordinated AskrJS 0.2 compatibility baseline across the CLI, its peer contract, and generated application templates.

## [0.0.25] - 2026-08-15

### Fixed

- Reject stale concurrent `askr add` transactions before they can silently lose a shared route, action registry, authorization, environment, or package-manifest edit.

## [0.0.24] - 2026-08-15

### Added

- Add `askr docs check` and `askr docs snapshot` for consumer-visible declaration documentation.

## [0.0.23] - 2026-08-08

### Added

- Support an explicit `outputReport.basePath` deployment prefix when validating root-absolute SSG asset references.

### Security

- Refresh the transitive Nano ID lockfile resolution to address the current audit advisory.

## [0.0.22] - 2026-08-07

### Changed

- Upgrade the CLI, templates, and analyzer to TypeScript 7 and refresh supported dependencies.
- Normalize test names to the repository's behavioral naming convention.

### Fixed

- Validate referenced SSG assets before publishing output reports while preserving intentionally mismatched emitted asset types.
- Diagnose state getter value reads across expressions while preserving callable JSX accessor props.
- Enforce statically provable `For` `by` and `byIndex` contracts without rejecting unresolved dynamic or optional values.

## [0.0.21] - 2026-08-04

## [0.0.20] - 2026-08-02

### Changed

- Update `vite-plus` to 0.2.6 after passing the complete cross-platform, template, packaging, and performance gates.
- Update `npm-registry-fetch` to 20.0.1 and `@npmcli/config` to 11.0.1 after isolated major-version verification.
- Measure the peer-solver benchmark as batched per-operation wall-clock time so isolated hosted-runner scheduling or garbage-collection pauses cannot create false regressions.

## [0.0.19] - 2026-08-02

### Fixed

- Resolve initial JavaScript and CSS references for the root SSG document and exclude framework-owned manifests from output reports.
- Preserve request-local generated theme styles in newly scaffolded SSG documents.

## [0.0.18] - 2026-08-02

### Added

- Inspect rendered canonicals before sitemap generation and reject duplicate or divergent URL policy.
- Generate deterministic SSG output reports with route, hydration, asset, JavaScript, CSS, raw, and gzip measurements.
- Enforce opt-in SSG route, hydration-share, asset, and aggregate output budgets before publishing staged output.
- Expand `askr analyze` coverage for route, render-scope, link-parameter, and theme-token contracts.
- Track npm dependency updates weekly with grouped Askr package updates and separate major updates.
- Verify the documented minimum Askr peer against the CLI build and test suite in CI.

### Security

- Run `npm audit` in CI, including the existing nightly workflow schedule.

## [0.0.17] - 2026-07-31

### Fixed

- Use the trusted publishing workflow for package releases.

## [0.0.16] - 2026-07-30

### Fixed

- Make database tooling work consistently across supported operating systems.

[Unreleased]: https://github.com/askrjs/askr-cli/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/askrjs/askr-cli/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/askrjs/askr-cli/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/askrjs/askr-cli/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/askrjs/askr-cli/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/askrjs/askr-cli/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/askrjs/askr-cli/compare/v0.0.25...v0.2.0
[0.0.25]: https://github.com/askrjs/askr-cli/compare/v0.0.24...v0.0.25
[0.0.24]: https://github.com/askrjs/askr-cli/compare/v0.0.23...v0.0.24
[0.0.23]: https://github.com/askrjs/askr-cli/compare/v0.0.22...v0.0.23
[0.0.22]: https://github.com/askrjs/askr-cli/compare/v0.0.21...v0.0.22
[0.0.21]: https://github.com/askrjs/askr-cli/compare/v0.0.20...v0.0.21
[0.0.20]: https://github.com/askrjs/askr-cli/compare/v0.0.19...v0.0.20
[0.0.19]: https://github.com/askrjs/askr-cli/compare/v0.0.18...v0.0.19
[0.0.18]: https://github.com/askrjs/askr-cli/compare/v0.0.17...v0.0.18
[0.0.17]: https://github.com/askrjs/askr-cli/compare/v0.0.16...v0.0.17
[0.0.16]: https://github.com/askrjs/askr-cli/compare/v0.0.15...v0.0.16
