# Changelog

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

- Align the package version with the coordinated Askr release.

## 0.8.0 - 2026-12-23

- Align the package version with the coordinated Askr release.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

## 0.5.1 - 2026-11-28

### Development

- Refresh the development toolchain and migrate package checks to Vite+.

## 0.5.0 - 2026-10-13

### Breaking

- Reduce the root API from 18 to 11 declaration names. Remove `createTestRequest`, `BodyRequestOptions`,
  `GetHeadOptions`, `RequestHandler`, `RequestTarget`, `FormValue` and `QueryValue`.
  See [each replacement](docs/0.5.0-api.md); no deprecated shim is retained.
- Custom cookie-store write failures now reject injection with the original error. Stores that ignore
  invalid cookies should resolve normally; built-in cookie-policy rejections are still ignored.

### Fixed

- Reject invalid redirect limits before running a target.
- Discard late responses after abort and keep cleanup failures from replacing the original outcome.
- Observe abort during custom cookie reads and writes; stop subsequent writes after cancellation.
- Set Node's required duplex mode for streaming request bodies passed through options.

### Validation

- Qualify the packed artifact through a normal install, strict TypeScript 6 and 7, complete public-name
  enumeration, seven negative removed-name assertions, and private-path rejection.
- Expand deterministic overlap, cookie ordering, abort/cleanup and stream-body coverage. Keep existing
  coverage thresholds and refresh compatible development dependencies.

The 0.5.0 changes are prepared for coordinated release. Tag creation and npm
publication run through the main-branch package workflow.

### Development

- Keep unit and coverage runs on the pinned Vitest and matching coverage provider;
  Vite+ continues to handle formatting, linting, and packing.
