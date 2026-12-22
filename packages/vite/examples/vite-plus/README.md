# Vite+ starter

This minimal island uses Vite+ 1.11.1 for development, production builds, lint
checks and Vitest tests. Keep the matching Vite+ core alias in `package.json`.

The starter consumes a packed artifact from this checkout. Start in the
monorepo root.

```sh
npm ci
npm run build
cd packages/vite
npm pack --ignore-scripts
cd examples/vite-plus
npm install
npm run check
npm test
npm run build
npm run dev
```

`check` runs static lint checks. All four scripts use `vp`. The package's browser
suite installs the starter against the actual tarball and exercises these
commands. A coordinated version bump updates the tarball path automatically.

The starter pins MSW 3.0.13 and imports tests from `vite-plus/test`. Its native
mock test runs real `@askrjs/fetch` requests through an Askr query, exercises
errors and retry, then closes interception and checks the real HTTP server.
The installed consumer test checks the dependency graph after both
`npm install` and `npm ci`.

Browser mocks are disabled by default. Generate the exact installed MSW
package's worker once:

```sh
npm exec -- msw init public --save
```

Set `VITE_ENABLE_MOCKS=true` in the development environment before running
`npm run dev`. The app awaits worker startup before mounting; `/api/profile`
then returns `{ "name": "Development profile" }`. The development check and
native tests do not require browser mocking. Production builds omit the mock
startup and handler code even when this development variable is set.
