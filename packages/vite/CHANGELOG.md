# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

### Fixed

- The `askrServer()` dev server renders pages over HTTPS. HTTP/2 requests were
  answered 500. Request URLs now start with `https`. This needs the `@askrjs/node`
  release that serves HTTP/2.
- A cached image variant that was cut short, or that another build was still
  writing, is no longer emitted. Cache entries are checked when read and appear
  only once complete. Entries written by earlier versions are not reused, so the
  first build encodes each image again.
- An image cache entry that cannot be written, for example on a full disk, no
  longer fails the build. The image is encoded again next time.
- Builds with `optimizeTemplates` no longer slow down quadratically as a module
  repeats more class and style literals. Output and source maps are unchanged.

## 0.8.0 - 2026-12-23

### Fixed

- A `.jsx` or `.tsx` file that imports `jsx`, `jsxs` or `Fragment`, or declares its own, now builds.
  The plugin no longer adds its own import of those names to every file; the automatic JSX runtime
  imports what the markup needs. A file that used one of the three names without importing it must
  now import it from `@askrjs/askr/jsx-runtime`, or it fails with a `ReferenceError` at runtime.
- An `image()` declaration that a formatter wrapped with a trailing comma is now processed. It was
  skipped or rejected, depending on where the comma was.
- In `.js`, `.jsx`, `.ts` and `.tsx` modules, calls of the `image` imported from
  `@askrjs/vite/image` are found by parsing the module, so an apostrophe in JSX text, a quote in a
  regular expression, a nested template or a comment no longer hides them. Aliased imports and
  template literal paths are processed too.
- Behaviour change: such a call with a computed path is now an error in client builds, naming the
  file, line and column, even if the code never runs. SSR builds and dev are unaffected. A client
  build warns when the first argument is not a `new URL(...)`.
- Calls of other functions named `image`, such as one imported through a barrel file, are processed
  as before, except that text in strings and comments and names declared in the same file are now
  left alone. A call that cannot be built still fails for a bare `image` imported from another
  module; a member such as `doc.image` now warns instead.
- Other formats are searched as before. In `.vue` or `.mdx` files an earlier apostrophe can still
  hide a declaration. That is not an error: the build warns when it finds none at all in the file.
  Script files that cannot be parsed never get this warning.
- The `askrServer()` dev server accepts page requests for the same hosts as Vite. Setting
  `server.host` no longer rejects `localhost` or the LAN address, leading-dot `allowedHosts` entries
  and `allowedHosts: true` work, and other hosts get Vite's 403. As in Vite, there is no host check
  over HTTPS.

### Changed

- Refresh the `oxc-parser` dependency to 0.164.0.

## 0.7.0 - 2026-12-12

### Breaking changes

- Require Node.js 26 or later.

### Fixed

- Declare the server dependency for consumers with isolated package installs.
  Require Askr 0.5.1 or later in the 0.5 line to match the server peer.
- Recommend the supported Sharp version when responsive image processing needs it.

## 0.5.1 - 2026-11-28

### Breaking changes

- Require the `vite-plus` peer for the plugin and remove support for using plain
  Vite alone. Switch the project to Vite+ and use a matching Vite+ core alias if
  the project resolves `vite` directly. See the [Vite+ setup](README.md).

### Tests

- Cover nested development routing.

## 0.5.0 - 2026-10-12

### Breaking changes

- Require the coordinated Askr 0.5 package cohort for the Core peer, Node
  runtime dependency, and Server development integration.
- Keep the named `askr` factory at the root; remove the duplicate default and
  `askrVitePlugin` exports. Remove the unused `ssrPrecompile` option, which never
  changed output.
- Keep `ImagePipelineOptions` at the root and remove its duplicate `/image`
  reexport. Keep per-declaration `ImageOptions` at `/image`.
- Narrow `/server` to `askrServer`, `createDocumentApp`, and their three option/plugin
  types. Retire the seven low-level marker and response/head/fragment helper
  exports while preserving the internal implementations.
- Document every removed name and its migration in
  [the migration guide](docs/migration-0.5.0.md). All four export keys and their
  Node/browser conditions remain.

### Fixed

- Watch declared source images directly and recreate emitted asset references for
  each build. Source-only replacement, deletion/recreation, repeated entry edits,
  unchanged declaration modules and removal of the last declaration now produce
  the current assets and checked metadata.
- Resolve declared image URLs using file-URL semantics, preserving spaces,
  Unicode and percent-encoded reserved characters in real filesystem paths.
- Encode emitted asset filenames in checked `src`/`srcset` URLs, so Node metadata
  with spaces, Unicode or reserved URL characters selects the same responsive
  candidates as the browser client instead of falling back to the full-size
  source image.
- Reject malformed checked Node metadata with an attributed rebuild instruction,
  preserving finite positive dimensions including fractional SVG dimensions.
  Missing source files identify the image and restoration step.
- Preserve preceding client metadata during SSR builds, including graphs that
  import image declarations.
- Remove stale image metadata at the start of a fresh client build, including
  builds with no remaining image declarations, so direct Node rendering cannot
  resolve asset URLs from a previous client output.

### Added

- Installed mock/test toolchain coverage using native Core/Fetch requests, real
  MSW browser workers, loading/error/retry, HMR and interception cleanup. Qualify
  Vite+ 0.3.3/MSW 2.15.0 as the primary Askr recipe using its built-in runner
  with the exact upstream alias-peer diagnostic. Keep plain Vite
  8.2.2/Vitest 5.0.3/MSW 2.15.0 as a peer-clean secondary compatibility control
  and Vite+ 1.1.0 as a separate runtime characterization, not a required upgrade.
- Explicit MSW 3/Vite+ and MSW 3/Vitest mocker peer-boundary regressions, plus
  development-only opt-in MSW 2 setup in the Vite+ starter. No plugin runtime,
  public API, peer range or production dependency changes.
- Pin the existing three-OS CI matrix to the qualified Node 24.21.0 and npm
  12.0.1 resolver so installed-toolchain graph assertions run with the recorded
  tool versions.
- Strict normally installed TypeScript 6 and 7 consumers covering all retained and
  retired public names, virtual server types, private paths and runtime namespaces.
- Real installed watch/recovery coverage for Vite 8.2.2 and Vite+ 0.3.3/1.1.0,
  original source maps for unusual paths and duplicate identical plugin setup,
  and deterministic captured-source recovery probes.
- Compatible development lock corrections for Vite+ 0.3.3,
  `tinypool` 2.1.2, `source-map-js` 1.2.2 and `sharp` 0.35.5.
  These development lock corrections preserve the existing toolchain ranges.

## 0.4.2 - 2026-10-08

### Breaking changes

- None.

### Deprecations

- None.

### Fixed

- Accept Vite+ 1.1.x and matching Vite+ core aliases as optional build-tool peers.
  Qualify regular Vite 8.2.2 and Vite+ 0.3.1/1.1.0 with clean installed consumers,
  browser HMR, server builds, and responsive images.
- Install browser engines for the complete hosted publication gate.

### Added

- Include a minimal Vite+ starter using `vp` for development, lint checks,
  tests, and builds against the checkout's packed artifact.

## 0.4.1 - 2026-09-30

### Fixed

- Decode versioned and legacy route metadata headers so Unicode metadata
  produced by `@askrjs/server` is restored correctly.
- Insert document fragments and head content literally, preserving replacement
  strings such as `$$`, `$&`, and backtick/apostrophe sequences.
