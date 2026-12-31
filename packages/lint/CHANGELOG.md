# Changelog

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

### Fixed

- `askr/render-scope-required` now reports `.then`, `.catch` and `.finally`
  callbacks on `fetch()`, async functions, `new Promise()`, `import()` and
  values annotated `Promise`, not only on `Promise.resolve()`. Existing code may
  get new errors; read the value during render and use it in the callback.
  Components, route handlers and render callbacks defined inside a handler or
  continuation are no longer reported for their own calls.
- `askr/no-hardcoded-theme-token` no longer reports a URL fragment or ID
  selector that reads as a hex color, such as `href="#add"`,
  `location.hash === "#feed"` or `querySelector("#bad")`. In an object, `to`
  counts as a fragment only in a navigation target.
- `askr/framework-config` checks the referenced configs of a solution-style
  `tsconfig.json` (no files of its own) instead of the solution file, and no
  longer offers to add `compilerOptions` to it.
- `askr/data-cancellation` and the other request cancellation rules no longer
  slow down quadratically in files with many requests that share or name their
  options object.
- `--fix` keeps CRLF line endings when `askr/import-subpath` splits an import or
  `askr/framework-config` rewrites `tsconfig.json`.
- `askr/route-path-syntax` says which paths to write instead of `:name?` and
  `:name.json`, which it cannot fix.
- `askr/stable-render-call` and `askr/stable-control-boundary` now report a call
  on the right side of `??=`, `||=` or `&&=`, which does not run on every render.

## 0.8.0 - 2026-12-23

### Fixed

- `askr/route-path-syntax` no longer asks for a leading slash on a relative
  route whose parent scope is unknown. Its fix turned working child routes into
  routes that throw at startup. A relative `route()` at the root inside a
  callback not passed to `group()`, such as
  `["b"].forEach(() => route("b", View))`, is no longer reported.
- Route path fixes are offered only when the result is valid and certain:
  `:name` inside a segment (such as `/tag:news`) and helpers used in unknown or
  mixed scopes are reported without a fix.
- The `askr/framework-config` fix no longer replaces a `jsxImportSource` the
  project already set to something else.
- `askr/stable-render-call` now reports calls that an earlier `return`, labelled
  `break`, or caught `throw` can skip. Existing code may get new errors,
  including in custom hooks, callbacks, async functions and generators that make
  such a call after an early return.
- `askr/stable-render-call` no longer reports a call in `finally` or `try` that
  no earlier exit can skip. In `try`, that also requires that nothing before the
  call or in its arguments calls, constructs, awaits, reads a property,
  destructures, iterates, spreads or tests with `in` or `instanceof`.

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
