# Changelog

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

### Fixed

- Stop the README naming a peer range of `@askrjs/askr` that the package no longer has.

## 0.8.0 - 2026-12-23

### Added

- Add the 20 icons introduced between Lucide 1.92 and 1.95. No icons were removed.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

## 0.5.2 - 2026-11-28

### Tests

- Verify the geometry of the installed Search icon.

## 0.5.1 - 2026-11-01

### Changed

- Refresh the generated icon set from Lucide 1.34.0 to 1.66.0: add 257 icon
  exports and update 100 SVG definitions without removing existing icon names.

### Development

- Upgrade the build and test toolchain to Vite+ 1.4 / Vitest 5 and refresh
  development dependencies.

## 0.5.0 - 2026-10-12

### Breaking changes

- Move `createIcon` and `IconNode` to the private generated-wrapper implementation.
  Custom icons compose `IconBase` from `@askrjs/askr/foundations/icon` with SVG children.
- Remove the duplicate root `IconProps` and `IconSizeToken` aliases. Import both
  from `@askrjs/askr/foundations/icon`. Generated icon names and documented per-icon
  paths retain their contracts.

### Fixes

- Correct documentation for the minimum Askr peer, default CSS size, and title
  accessibility precedence. Exercise real app cleanup in icon DOM tests.

### Development

- Refresh the locked development toolchain within its existing ranges: Vite+ 0.3.3 uses patched Tinypool 2.1.2, and source-map-js resolves to 1.2.2. Package runtime dependencies and public contracts are unchanged.

- First-party development workflows use Vite+; specialized compiler, runtime,
  browser, and package checks remain part of validation.
