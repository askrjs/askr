# Askr Lint

`@askrjs/lint` is a Vite+ lint plugin for Askr applications. Its preset enables
all 44 Askr checks, including rules that follow imported
route definitions and compare files across a workspace.

## Set up

The lint plugin uses Vite+ `^1.10.0`. If your project already uses Vite+,
add `@askrjs/lint` as a development dependency and include the preset in the
root `vite.config.ts`. The standalone `@askrjs/lint/project` entry also works
in Node.js tools without Vite+.

```ts
import { defineConfig } from "vite-plus";
import { askrLint } from "@askrjs/lint";

export default defineConfig({
  lint: askrLint,
});
```

Run `vp lint` from the project root. Native Vite+ options control which files
to report, rule severities, and whether warnings fail CI. `vp lint --fix`
can apply safe code fixes in linted source files, such as splitting imports
by public subpath. Configuration fixes are reported with instructions for
editing the relevant project file.

## Customize

Use the same `lint.rules` overrides as for any Vite+ lint rule. Optional
`lint.settings.askr` entries let a project add analyzer exclusions or identify
specific route registries for the route access policy check.

```ts
import { defineConfig } from "vite-plus";
import { askrLint } from "@askrjs/lint";

export default defineConfig({
  lint: {
    ...askrLint,
    rules: {
      ...askrLint.rules,
      "askr/stable-key": "error",
    },
    settings: {
      askr: {
        exclude: ["fixtures/**"],
        protectedRegistries: [{ file: "src/routes.ts", export: "reports" }],
      },
    },
  },
});
```

Workspace rules read the project even when Vite+ selects a subset of its
files. Findings appear on the linted file that owns them. Protected registry
paths are relative to the project root. Projects with existing
`package.json#askr.analyze` exclusions and protected registries can continue
using them when `lint.settings.askr` is absent.

## Development

Use Node.js 26 or later.

```sh
npm ci
npm run check
npm run bench
```

The [false-positive audit](https://github.com/askrjs/askr-lint/blob/main/docs/false-positive-audit.md) records the review of every rule.

See the [Askr lint rule reference](https://github.com/askrjs/askr-lint/blob/main/docs/rules.md)
for rule behavior. This package also exposes the shared rule catalog and
workspace analysis API from `@askrjs/lint/project` for framework tooling. This
entry point can run in a Node.js tool without Vite+.
