# Changelog

## Unreleased

## 0.7.0 - 2026-12-12

- Align the package version with the coordinated Askr release.

## 0.5.1 - 2026-11-28

### Added

- Export `@askrjs/monaco/explicit` for apps that supply their own Monaco
  namespace or loader and want to omit the default bundle.

### Fixed

- Register the JavaScript and TypeScript language definitions in the lazy-worker example.

## 0.5.0 - 2026-10-10

### Breaking changes

- Export only `MonacoEditor`, `MonacoEditorProps`, and `MonacoEditorOptions` from
  the root. Import the component from `@askrjs/monaco`; the duplicate
  `@askrjs/monaco/monaco-editor` path is removed.
- Remove `@askrjs/monaco/testing`, `createMonacoEditorTestDriver`, and
  `MonacoEditorTestDriver` from the published contract. Use Monaco's native edit
  and history APIs in application tests; the repository driver is now private.
- Move `MonacoEditorInstance`, `MonacoTextModel`, `MonacoUri`, and
  `MonacoNamespace` aliases into implementation ownership. Import the native
  editor/model/URI types from `monaco-editor` instead.
- Move `MonacoLoader`, `MonacoBeforeMount`, `MonacoMountHandler`, and
  `MonacoErrorHandler` aliases into implementation ownership. Derive callback
  types from the corresponding `MonacoEditorProps` fields.

### Fixes

- Validate Monaco with DOMPurify 3.4.16, which fixes GHSA-p98j-92pf-mc4p and
  GHSA-6688-9rhm-gjv2. This repository override does not control an application's
  dependency tree; applications must also resolve a patched DOMPurify version.
- Update the locked development toolchain within its existing ranges to use
  patched Tinypool 2.1.2 and source-map-js 1.2.2.
- Deliver synchronous loader exceptions to `onError`, matching rejected loaders.
- Ignore obsolete loader completions before they clear the active load, so
  unrelated updates cannot start duplicate loads.
- Release a wrapper-owned model immediately when editor creation fails; preserve
  caller-owned models and allow recovery on a later update.

### Development

- First-party development workflows use Vite+; specialized compiler, runtime,
  browser, and package checks remain part of validation.
