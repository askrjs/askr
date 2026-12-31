# Changelog

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

### Fixed

- Stop comparing the parameter counts of messages at runtime. `createI18n` threw
  "Invalid i18n message signature" for well-typed catalogs, such as a source
  `(count, unit: string = "items")` translated as `(count, unit?: string)`. The
  types still check parameters. Untyped callers are no longer told of a message
  whose parameters differ.

## 0.8.0 - 2026-12-23

- Align the package version with the coordinated Askr release.

## 0.7.0 - 2026-12-12

### Breaking changes

- Require Node.js 26 or later.

### Fixed

- Require Askr `^0.5.2 || ^0.7.0` to preserve the active locale during deferred server rendering.

## 0.5.1 - 2026-11-28

### Tests

- Verify locale isolation and hydration in consumers using deferred SSR.

## 0.5.0 - 2026-10-12

### Breaking changes

- Require Core `>=0.5.0 <0.6.0`; upgrade `@askrjs/askr` together with i18n.
- Retain the four runtime helpers and the authored `Catalog`, `CatalogMessage`
  and serialized `I18nHydration` contracts at the root. Move `I18n`,
  `I18nScopeProps`, `LocaleAttributes`, `LocaleAttributeTarget`, and `TextDirection`
  to private ownership; derive their types from the service and helper methods.
- Hide accidentally published inference types `CatalogKey`, `LocaleOf`,
  `MessageArgs`, `MessageAt`, `SameTuple`, `ValidCatalog`, and `ValidCatalogs`.
  Let `createI18n` infer catalog keys and message argument tuples.

### Fixes

- Require catalog maps and source catalogs to have the documented object shape,
  with corrective errors for malformed runtime input.
- Reject inherited object methods as missing messages; explicitly authored
  prototype-named messages remain valid.
- Require formatted message results to be strings on both scoped and explicit
  locale paths, with the same corrective error.

### Development

- Refresh the portable lock against the qualified Core 0.5.0 candidate.
- Refresh the locked development toolchain within its existing ranges: Vite+ 0.3.3 uses patched Tinypool 2.1.2, and source-map-js resolves to 1.2.2. Package runtime dependencies and public contracts are unchanged.

- First-party development workflows use Vite+; specialized compiler, runtime,
  browser, and package checks remain part of validation.
