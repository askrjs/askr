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

- Redact credential names written in camel case or with a glued prefix in `logging()`, such as
  `accessToken`, `refreshToken`, `clientSecret` and `xApiKey`. Paging parameters such as
  `pageToken` are now redacted like `page_token`.
- Redact bracketed names such as `token[]` and `user[password]`, and signatures and other secrets:
  `signature`, `sig`, `X-Amz-Credential`, `Ocp-Apim-Subscription-Key` and `code_verifier`.

- Treat `timeout: Infinity` as no timeout, and limit a longer timeout than timers
  allow to about 24.8 days. Both timed out after 1 ms. `NaN` now fails with a
  `request` result without sending.
- Send a `multipart()` body with its boundary when the client or the call also
  sets `content-type`, which is now replaced.
- Do not read a `Blob` or `FormData` body into memory when `apiKeyAuth()` adds the
  key to the query. The blob or form is sent on as before.
- `logging()` also redacts a header whose name runs on after a credential word, however
  it was cased, such as `tokenValue`, `apiKeyId` or `authorizationHeader`.

## 0.8.0 - 2026-12-23

### Fixed

- Fail with a `request` result, before sending, when a path parameter is `null` or makes a whole
  path segment empty, `.` or `..`. Such values previously sent the request to a different address.
- Keep the request body when `apiKeyAuth` adds the key to the query in a browser. Such requests
  previously failed with a `network` result.
- Leave the response body readable when `retry` stops because waiting would pass the deadline.
- Honor abort and timeout after `retry` discards a streamed error response. Both were previously
  ignored and the remaining attempts still ran.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

## 0.5.1 - 2026-11-28

### Fixed

- Cancel discarded response bodies before retrying requests.

## 0.5.0 - 2026-10-12

### Changed

- Coordinate the Schema development dependency on `>=0.5.0 <0.6.0`.

### Breaking changes

- Prepare the 0.5.0 root and middleware barrels as a curated 31-name surface,
  reduced from 54 names. Remove `pathNames`, the twenty implementation/inference
  type aliases listed in [the complete API migration](docs/0.5.0-api.md), and
  middleware `RetryOptions`/`TelemetryHooks`. Use endpoint factories, inferred
  operation/client types and `Parameters` for middleware configuration; retain
  `ClientOptions`, `Codec`, `FetchResult`, `Middleware` and `Validator`.

### Added

- Verify the complete runtime/declaration surface and removed/private imports
  from a real packed install in three-OS CI, with source coverage reports.

### Fixed

- Stop a retry when cancellation occurs between its backoff timer and awaiting
  continuation, and skip transport after asynchronous middleware has outlived
  caller cancellation or timeout.
- Settle cancelled calls without waiting for stalled middleware or custom
  transports; consume late failures and prevent late responses from starting
  stream ownership or replacing the cancelled result.
- Cancel undelivered response streams and release call cleanup when outward
  middleware stalls or throws, preserving the primary failure if source
  cancellation itself rejects.
- Preserve abort/timeout causes when buffered body decoding is interrupted,
  including the response identity, status and request URL.
- Preserve timeout classification when a timeout ends retry backoff, including
  after a backwards wall-clock adjustment.
- Update compatible development tooling and transitive dependencies to clear
  the reported formatter/worker and source-map advisories.
- Run packed-test npm commands through Node so the test executes on Windows.

## 0.4.2 - 2026-09-30

### Fixed

- Avoid teeing response streams when decoding so unread stream branches do not
  buffer the full response in memory.
- Keep caller abort signals and request timeouts active while a streamed
  response body is being consumed.
