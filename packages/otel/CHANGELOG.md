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

## 0.5.0 - 2026-10-12

### Breaking changes

- Keep the root factory `createTelemetry` and configuration `TelemetryOptions`.
  Move `Telemetry`, `TelemetryLevel`, `TelemetryOperation`, `TelemetryFields`,
  and `TelemetryLogger` into private ownership. Use
  `ReturnType<typeof createTelemetry>` for an instance, `TelemetryOptions['logger']`
  for a sink, and method parameter types for levels, operations, and fields.
- Drop nonfinite numeric fields, nested values, and values of the wrong field
  type before/after custom sanitization. Status/duration fields require finite
  numbers; identity fields require strings.

### Fixes

- Isolate rejected async `onDroppedField` diagnostics without awaiting them,
  preserving synchronous results, original application failures and span cleanup.
- Isolate rejected async loggers without awaiting them or replacing application
  results/errors.
- Preserve exact-once work and its result/error if the tracing provider throws
  before or after the span callback.
- Mark undefined throws/rejections as errors and isolate hostile exception
  inspection so it cannot replace the original failure or skip span cleanup.
