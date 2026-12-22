# Changelog

## Unreleased

### Changed

- Refresh the `ignore`, `js-yaml` and `minimatch` dependencies.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

## 0.1.1 - 2026-12-07

### Fixed

- Resolve Windows path aliases consistently when checking protected registries
  and locating workspace TypeScript configuration.

## 0.1.0 - 2026-12-06

- Establish the Askr lint plugin package and repository tooling.
- Expose all 41 Askr analyzer rules through a Vite+ lint preset.
- Preserve default imports and byte-order marks when splitting imports. Keep
  annotated imports report-only and reject stale edits during fix application.
- Scan workspaces whose root TypeScript configuration declares no input files.
- Check mutation invalidation opt-in and cancellation in route loaders and watch callbacks.
- Reduce false positives from option spreads and methods, valid resource and stream
  overloads, shadowed symbols, browser-only callbacks, Markdown examples, and
  callable state accessors.
