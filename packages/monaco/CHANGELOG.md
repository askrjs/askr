# Changelog

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

### Fixed

- An async `beforeMount` is called once when the editor re-renders while it is
  pending, instead of once per render.
- An inline `loadMonaco` function no longer restarts the load on every render.
  Behaviour change: the first loader is kept while its load is pending, so
  passing another one does not replace it. The new one is tried on the next
  render only if the first load fails.
  Give the editor a new `key` to switch loaders.
- An `onError` that stores the error in state no longer loops. A failed load,
  `beforeMount`, `path` model or editor creation is still tried again on the
  next render, but `onError` is not called again for the same step with an error
  of the same name and message, until that step has worked or `path`, `model` or
  `monaco` has changed.
- A failing `updateOptions`, `layout` or `setTheme` is reported to `onError`
  once in the same way, so storing that error in state no longer loops.
- An inline `overrideServices` object no longer recreates the editor on every
  render. Behaviour change: it is read when the editor is created, so passing
  another one does not recreate it. Monaco applies overrides only for the first
  editor of a page.

## 0.8.0 - 2026-12-23

### Fixed

- Changing `path` shows the new file's `value` or `defaultValue` instead of the
  previous file's text. Each path now keeps its own model, so returning to it
  restores unsaved text, undo history and view state. These models are disposed
  when the editor unmounts, not when `path` changes. Another editor may show a
  path this one has left, and shares its model. If `path` names a model that
  cannot be used, the editor shows no model instead of the previous file.
- `value` is written only when it changes, as an edit that can be undone. A path
  change alone no longer replaces a file's text. A re-render with an unchanged
  `value` no longer reverts what was typed.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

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
