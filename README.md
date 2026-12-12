# Askr

[![CI](https://github.com/askrjs/askr/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/askrjs/askr/actions/workflows/ci.yml)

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

## Agent skills

Choose a skill interactively with `gh skill install askrjs/askr`, or install
one [Askr skill](https://github.com/askrjs/askr/tree/main/skills) for Codex
from your application repository.

```sh
gh skill install askrjs/askr askr-routing-layouts --agent codex --scope project
gh skill list
gh skill update askr-routing-layouts --dry-run
gh skill update askr-routing-layouts
```

Use `--scope user` to make a skill available across projects or `--all`
in place of a skill name to install the full catalog. GitHub CLI prefers
the latest release. For unreleased skills, add `--pin <commit-sha>` or
install from an Askr checkout with `gh skill install ./skills --from-local --all --agent codex`.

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
relinks the CLI so the examples use the freshly built executable. Workspace lint
checks build order and local links. Consumer tests install tarballs outside the
checkout to catch missing or unexpected dependencies.

Use `npm run check -w @askrjs/ui` to check one package. Use `npm run check`
for all package and application checks. Browser tests require Playwright.
Run `npm run acceptance` for the example and Destroyer acceptance suites.

## Continuous integration

CI builds all packages once and runs the checks in parallel. To repeat a job,
run `npm ci`, `npm run build`, then the matching root command, for example
`npm run check:runtime` or `npm run check:examples`. See the [workflow](.github/workflows/ci.yml)
for the browsers each job needs.

Each package's `verify` script checks existing build output. Its `check` script
builds the package first. When adding a package, include it in one root
`check:*` group. Workspace lint checks that each package appears exactly once. The UI browser tests run
separately by engine, for example `npm run check:ui-firefox`.

## Shared tooling

Run `npm run lint`, `npm run fmt -- --check` and `npm run typecheck` at the root.
The root owns Vite+, Playwright and TypeScript. Use `vp test`
and imports from `vite-plus/test`. Vite+ supplies Vitest. Coverage and browser
providers are explicit development dependencies.

TypeScript 7 runs `tsc`. The CLI, lint plugin and declaration checks use the
TypeScript 6 compiler API for source analysis. Consumer checks target TypeScript 7.
Keep repository checks in [lint](lint/), shared scripts in [tooling](tooling/)
and the published lint plugin in [packages/lint](packages/lint/).

See [contributing](CONTRIBUTING.md), [repository history](HISTORY.md) and [coordinated changes](packages/askr/docs/development/coordinated-release.md).
