# Askr

Askr is a TypeScript UI framework with getter-based state, fine-grained updates,
and one route graph for client rendering, server rendering and static generation.

## Use Askr

Install the runtime in your app.

```sh
npm install @askrjs/askr
```

Add headless components when you need them.

```sh
npm install @askrjs/ui
```

See the [runtime guide](packages/askr/README.md), [documentation](packages/askr/docs/README.md)
and [progressive examples](examples/README.md). [Destroyer](examples/destroyer/)
is a full-stack application built against the local packages.

## Packages

| Area | Packages |
| --- | --- |
| Runtime and rendering | [askr](packages/askr), [server](packages/server), [node](packages/node), [vite](packages/vite) |
| Components and design | [ui](packages/ui), [themes](packages/themes), [charts](packages/charts), [logos](packages/logos), [lucide](packages/lucide), [monaco](packages/monaco) |
| Application services | [auth](packages/auth), [schema](packages/schema), [fetch](packages/fetch), [orm](packages/orm), [i18n](packages/i18n), [otel](packages/otel) |
| Developer tools | [cli](packages/cli), [lint](packages/lint), [testing](packages/testing) |

## Develop locally

Use Node 24+ and npm 12. Run these commands at the repository root.

```sh
npm ci
npm run build
npm run test:workspace
npm run build:examples
npm run check -w destroyer
```

The private root owns the lockfile. Each package owns its exports, dependencies,
tests, version and changelog. npm builds packages in workspace order, then
relinks the CLI so the examples use the freshly built executable. The workspace
test checks that order, verifies local links and installs tarballs outside the
checkout to catch missing or unexpected dependencies.

Use `npm run check -w @askrjs/ui` to check one package. Use `npm run check`
for all package and application checks. Browser tests require Playwright.
Run `npm run acceptance` for the example and Destroyer acceptance suites.

See [contributing](CONTRIBUTING.md), [repository history](HISTORY.md) and [coordinated changes](packages/askr/docs/development/coordinated-release.md).
