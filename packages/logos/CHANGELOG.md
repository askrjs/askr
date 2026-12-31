# Changelog

## [Unreleased]

## [0.9.2] - 2026-12-31

- Align the package version with the coordinated Askr release.

## [0.9.1] - 2026-12-27

- Align the package version with the coordinated Askr release.

## [0.9.0] - 2026-12-24

### Fixed

- Paint `AppleLogo` and `GitHubLogo` in the `color` prop, which had no visible effect. The other logos keep their brand colors. A value that can't be a color, because it holds `;`, braces, a backslash, a comment or `url(...)`, is ignored.

## [0.8.0] - 2026-12-23

- Align the package version with the coordinated Askr release.

## [0.7.0] - 2026-12-12

- Require Node.js 26 or later.

## [0.5.1] - 2026-11-28

### Tests

- Verify the SVG geometry emitted by rendered logos.

## [0.5.0] - 2026-10-10

### Removed

- **Breaking for 0.5:** remove the `./logos/*` import paths. Import
  `AppleLogo`, `FacebookLogo`, `GitHubLogo`, `GoogleLogo`, and `MicrosoftLogo`
  by name from `@askrjs/logos`; root imports support tree shaking.
- **Breaking for 0.5:** make `createLogo`, `LogoAttribute`, `LogoAttributes`,
  `LogoNode`, `LogoProps`, and `LogoTag` private. Use `IconBase` and `IconProps`
  from `@askrjs/askr/foundations/icon` for custom wrappers and prop annotations.

### Changed

- Qualify the curated runtime and type surface from an installed tarball,
  including rejected deep imports and a GitHub-only tree-shaken bundle.
- Extend SVG sanitization, accessibility precedence, class/style/ref forwarding,
  and server/client parity coverage. The probes found no runtime defect.

### Development

- Refresh the locked development toolchain within its existing ranges: Vite+ 0.3.3 uses patched Tinypool 2.1.2, and source-map-js resolves to 1.2.2. Package runtime dependencies and public contracts are unchanged.

- First-party development workflows use Vite+; specialized compiler, runtime,
  browser, and package checks remain part of validation.
