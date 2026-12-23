# Changelog

## Unreleased

### Added

- Accept the `uri-reference` string format, which checks an RFC 3986 URI or a
  relative reference such as `about:blank` or `/problems/1`.

### Fixed

- Reject an object property, array item, record value or `allOf` member whose schema fails
  without issues. The parent previously succeeded and dropped or kept the value.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

## 0.5.1 - 2026-11-28

### Tests

- Check parity between supported format validators and their schema projections.

## 0.5.0 - 2026-10-12

### Breaking changes

- Prepare a seven-name root API for 0.5.0, reduced from 21 reachable declaration
  names. Remove `SafeParseResult`, `StringFormat` and twelve leaked implementation
  names through an explicit barrel. [Complete decisions and migration](docs/0.5.0-api.md)
  retain the six real authoring/integration types and the `schema` namespace.
- Reject invalid constructor constraints, non-finite literals, duplicate enums,
  empty combinators and cyclic/projection depth above 256 with construction errors.
- Return one root size issue before visiting children of input exceeding
  `maxItems`/`maxProperties`.

### Added

- Packed positive/negative runtime/type contracts in ordinary three-OS CI,
  implementation coverage and a complete builder projection parity matrix.

### Fixed

- Preserve array shape and opaque raw-parser objects in `allOf` results while
  continuing to merge plain object intersections.
- Check `multipleOf` using exact canonical decimal divisibility so large integer
  nonmultiples and quotient underflow cannot pass validation; retain large
  decimal multiples and handle quotient overflow without rejecting valid values.
- Snapshot constructor options, enum members and object declarations so later
  caller mutation cannot change parsing while leaving its projection frozen.
- Validate sparse array slots explicitly and prevent inherited entries from
  satisfying missing own slots, preserving complete index paths.
- Bound projection construction with cycle/depth guidance while permitting
  shared references and recovery after rejected construction.
- Invoke the packed test's npm CLI through Node so it executes on Windows.
- Update compatible development tooling to clear worker/formatter/source-map
  dependency advisories.

## 0.4.1 - 2026-09-30

### Fixed

- Accept nil and max UUID sentinel values while continuing to reject malformed values.
