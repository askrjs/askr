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

- Revoke the replacement refresh token when `logout` with `revoke: true` happens while the session
  is being refreshed. It was discarded but stayed valid at the provider. Such a logout no longer
  cancels the refresh request at once; the request has ten more seconds to answer. Other logouts
  cancel it at once, as before.
- Succeed when a session is logged out twice at once. The second logout failed with
  `invalid-transaction`. A logout with no session and no `provider` also no longer fails on
  `revoke` or `providerLogout`, and one that names a `provider` no longer fails because the session
  has ended.

## 0.8.0 - 2026-12-23

### Breaking changes

- `createAuth` now takes `scopes` only from the validated token, for bearer and
  cookie JWTs. A `scope` value on a principal loaded from `principals` no longer
  grants or replaces scopes, so a token without a `scope` claim has none and
  `requireScope` answers 403. If your scopes live on the stored principal, put
  them in the token when you issue it, for example
  `issuer.issue({ subject, scope: "read write" })`, before upgrading, and have
  tokens issued without it replaced. Cookie JWTs now report their scopes.

### Fixed

- A failing client secret function, for example during a secret manager outage,
  no longer forces users to sign in again. The refresh token is kept and the
  next request retries.
- The built-in session store no longer checks every stored record on each read
  and write, so request time no longer grows with the number of sessions.
- `createProviderSession` now reuses a provider's discovery document for an
  hour instead of fetching it on every login, callback and logout. Token
  refresh and account checks still fetch it, so a provider outage is found
  before the refresh token is used. Signing keys are still fetched as before.
  Restart to pick up a changed endpoint sooner.
- SAML responses whose base64 is wrapped over several lines are no longer
  rejected as malformed.
- TOTP provisioning URIs now write spaces in the issuer as `%20`, so
  authenticator apps no longer show "Acme+Co". Accounts enrolled with the old
  URI keep producing the same codes.
- Passing an unusable key, such as a public key, to `createJwtSigner` or
  `createJwtIssuer` no longer crashes the process with an unhandled rejection.
  Signing rejects with the error instead.
- A JWKS endpoint that is failing is now asked at most once per
  `jwksRefreshCooldownSeconds` (30 by default). Until then, a token that needs a
  refresh is rejected with the last fetch error, including right after startup.
- Sign-in no longer fails when the provider's clock is slightly ahead of yours.
  ID tokens now allow 60 seconds of clock skew, and you can set
  `clockSkewSeconds` on `createOidcClient`, `validateOidcIdToken` or
  `createProviderSession`, from 0 to 300; 0 restores the previous strict check. Other JWT
  validation is unchanged.
- Sign-in and token refresh without a session store no longer fail with
  `session-oversize` when the provider's tokens are long. The session cookie no
  longer carries the session contents, only an encrypted reference to them, so
  its size no longer depends on the tokens. Sessions without a store still live
  in one process's memory and are lost when it restarts.
- A session too large to read back, over 1 MiB once encrypted, now fails with
  `session-oversize` instead of being saved and then treated as signed out.
- Sign-in and logout `returnTo` paths whose normalized pathname starts with
  `//` are now rejected as invalid configuration.
- SAML `AuthnRequest` messages and service provider metadata no longer declare
  their root namespace twice, so strict XML parsers accept them. Each namespace
  is now declared once, on the root element.
- The provider sign-in callback now ignores unrecognised parameters instead of
  rejecting the sign-in, so Google's `scope`, `authuser`, `prompt` and `hd` work.
  Ignored parameters are not read, stored or passed on. A repeated parameter is
  still rejected.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

## 0.5.2 - 2026-11-28

### Development

- Refresh the development toolchain and strengthen authentication regression tests.

## 0.5.1 - 2026-11-01

### Changed

- Refresh the XML signature and encryption runtime dependencies to `xml-crypto`
  6.4.0 and `xml-encryption` 6.0.2. No public API changes.

### Development

- Move first-party build and test tooling to Vite+ 1.4 and Vitest 5, and update
  Playwright, TypeScript 6 compatibility, Node types, and package linting tools.

## 0.5.0 - 2026-10-10

### Breaking changes

- Internalize nine develop-only server/preset type exports: `ProviderTokenRequest`, `ProviderLoginRequest`, `ProviderLogoutRequest`, `ProviderCapabilities`, `ProviderClientAuthentication`, `Auth0ProviderOptions`, `MicrosoftProviderOptions`, `GoogleProviderOptions`, and `AppleProviderOptions`. Derive their unchanged shapes from retained methods, `ProviderDefinition`, or preset factories; see the [type migration](docs/0.5.0-api.md#method-and-factory-type-ownership). The final surface is 92 entrypoint/name pairs (33 values, 59 types); runtime behavior and factories are unchanged.

- Remove ten JWT/OIDC, CBOR/COSE and browser encoding implementation names from public entrypoints. See [every removal and replacement](docs/0.5.0-api.md). Keep the low-level OIDC/passkey entries and the public `CoseAlgorithm` credential contract; the separate browser-session retirement is described below.

- Remove `@askrjs/auth/browser` and withdraw the develop-only `@askrjs/auth/auth0` SDK adapter, their browser-held session types/implementations, private SPA examples and optional Auth0 SPA SDK dependency. Migrate application sign-in to Server provider auth plus Core session binding; retain `/oidc`, `/webauthn-client` and native `/providers/auth0`. See the [breaking migration](docs/0.5.0-api.md#browser-session-migration).

### Added

- Native Google server preset at `@askrjs/auth/providers/google`, with signed hosted-domain checks, explicit API permissions, offline consent recovery and server-owned revocation. See [server setup](docs/providers-google.md); live-provider qualification remains pending.
- Native Apple server preset at `@askrjs/auth/providers/apple`, with ES256 client secrets, bounded server-only profile observation and CAS-owned daily account verification. See [server setup](docs/providers-apple.md); live-provider/PKCE qualification remains pending.
- Shared server provider-session engine with one-time callback authority, sealed sessions, refresh-family serialization, cancellation and stale-response fencing.
- Native Microsoft Entra ID preset at `@askrjs/auth/providers/microsoft`, with exact single-tenant issuer checks, explicit qualified API scopes, confidential rotating renewal and provider logout. See [server setup](docs/providers-microsoft.md); live-provider qualification remains pending.
- Native Auth0 preset at `@askrjs/auth/providers/auth0`, including explicit API audiences, signed organization checks, rotating refresh grants, OIDC logout and server-side revocation. See [server setup](docs/providers-auth0.md); live-provider qualification remains pending.
- Bounded native OIDC provider authorization parameters, retaining exact callback state/nonce and signature checks.
- Installed package contract checks under TypeScript 6 and 7, and Chromium/Firefox/WebKit browser qualification.
- Real signing-key rotation, clock equality/failure/recovery, signed WebAuthn mismatch and TOTP period/replay-ownership probes.

### Fixed

- Coordinate final cached and renewed server token delivery with shared-store logout and identity replacement, including delayed authority-read responses.
- Reject non-finite session/JWT clocks and timed issuance whose expiration cannot advance.
- Reject invalid SAML clocks, time policies and request lifetimes before returning or consuming authentication state.
- Reject invalid TOTP timestamps and skip drift counters outside the non-negative safe integer range.
- Bind an explicit OIDC authorized party to the configured client even for a single audience, and reject additional audiences without configured trust.
- Dispatch npm artifact checks through Node on Windows.
- Limit OIDC discovery, token and JWKS bodies to 1 MiB of streamed decoded bytes; enforce the provider-session token's existing 128 KiB text limit during streaming and cancel reads on overflow or abort.

### Development

- First-party development workflows use Vite+; specialized compiler, runtime,
  browser, and package checks remain part of validation.

## 0.4.2 - 2026-10-08

### Breaking changes

- None.

### Deprecations

- None.

### Added

- Optional `@askrjs/auth/browser` session lifecycle with memory-only tokens,
  one-time redirect transactions, shared expiry renewal, correlated web-message
  transport, cancellation/disposal guards, and a standalone signed-provider SPA.

### Fixed

- Validate OIDC ID tokens in browsers without a Node `Buffer` polyfill while
  retaining canonical base64url, UTF-8, signature, and nonce validation.
- Install browser engines for the complete hosted publication gate.

## 0.4.1 - 2026-09-30

### Fixed

- Refresh OIDC signing keys for each token exchange so IdP key rotation takes
  effect without restarting the application.
- Decode JWT header and claim JSON as UTF-8 so non-ASCII claim values remain
  intact.
