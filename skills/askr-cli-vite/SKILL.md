---
name: askr-cli-vite
description: "Choose an askr create starter or fix Askr Vite plugin, JSX, dev server, package version and production build wiring."
license: Apache-2.0
---

# Askr CLI and Vite

Check the app's package scripts, installed `@askrjs/cli` version and the
entry the failing command uses. Compare bare `askr --version` with the
workspace binary when a shell and an npm script disagree.

## Bad

A new TSX file resolves `react/jsx-dev-runtime`. Install React and add a
second JSX transform. That can make dependency resolution succeed while
leaving Askr components compiled for the wrong runtime.

## Good

Find the Vite config used by the failing entry, including any separate
test or server config. Compare it with the matching starter. In a minimal
Vite+ app, the Askr plugin handles TSX.

```ts
import { defineConfig } from "vite-plus";
import { askr } from "@askrjs/vite";

export default defineConfig({ plugins: [askr()] });
```

Merge into the current config. Preserve its other plugins, lint settings,
aliases and server options. For the generated Vite+ app check
`"jsx": "preserve"` and `"jsxImportSource": "@askrjs/askr"` in the
tsconfig that includes this file. Check for a closer tsconfig, a per-file
pragma or another plugin claiming TSX. Keep the starter's Vite alias and
override aligned. Ordinary Vite projects can keep their existing host.

## Scaffold deliberately

- Run `askr create minimal my-counter` to learn state and routing with one test.
- Choose `spa` for a browser app with a dashboard or `startkit` for the
  default product shell with example flows.
- Choose `ssr` for request-time HTML, `full-stack` for pages and an API,
  or `ssg` for build-time HTML.
- Use `--no-install` to inspect a scaffold before installing. Compare
  against a separate scratch project when repairing an existing app.
  Skills are available separately via `gh skill install askrjs/askr`.

Check the affected route in dev, edit it to exercise hot reload, then
load a deep link from the built output. For a toolchain upgrade, check
the installed version separately from the peer range promised to consumers.
A successful build on the latest version says little about the oldest one.
