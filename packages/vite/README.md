# @askrjs/vite

[![CI](https://github.com/askrjs/askr/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/askrjs/askr/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40askrjs%2Fvite.svg)](https://www.npmjs.com/package/@askrjs/vite)

Vite+ plugin for Askr JSX and template transforms.

`@askrjs/vite` is the build-time glue that lets Askr projects use the
framework's JSX and template conventions inside a Vite+ app.

## Install

Use the same Vite+ and core alias versions as the [starter](examples/vite-plus/README.md).

```sh
npm install @askrjs/askr
npm install -D @askrjs/vite
npm install -D -E vite-plus@1.11.1 vite@npm:@voidzero-dev/vite-plus-core@8.4.4001
```

The plugin requires Vite+ and Askr. The supported Askr ranges are
`>=0.5.1 <0.6.0` and `^0.7.0`. The 0.5.1 minimum keeps the plugin compatible
with the server integration. Use `vp dev`, `vp build` and the built-in `vp test`.

## Test runners and API mocks

The starter imports tests from `vite-plus/test`. To add MSW and generate its
browser worker, run these commands from your project root.

```sh
npm install -D -E msw@3.0.13
npm exec -- msw init public --save
```

The [native mock test](examples/vite-plus/tests/Mock.test.ts) runs real
`@askrjs/fetch` requests through Askr queries. The
[browser setup](examples/vite-plus/src/mocks.ts) awaits `worker.start()`
before the island mounts. Set `VITE_ENABLE_MOCKS=true` to enable it during
development. Production builds omit the mock setup.

The installed consumer tests check dependency resolution after both
`npm install` and `npm ci`. The starter requires a clean `npm ls --all`.
The suite also covers the following older toolchains for compatibility.

| Build tool  | Test runner  | Mock library | Dependency checks                                        |
| ----------- | ------------ | ------------ | -------------------------------------------------------- |
| Vite+ 0.3.3 | `vp test`    | MSW 2.15.0   | One known peer conflict with the Vite alias              |
| Vite+ 1.1.0 | `vp test`    | MSW 2.15.0   | One alias conflict reported by two packages              |
| Vite 8.2.2  | Vitest 5.0.3 | MSW 2.15.0   | Internal compatibility test with a clean dependency tree |

The older Vite+ distributions bundle `@vitest/mocker` with peer ranges for
ordinary Vite 6, 7 or 8. The bundled Vitest 5.0.3 in Vite+ 1.1.0 also expects
those Vite versions. The tests allow only the specific alias conflicts above.
Use MSW 2.15.0 with these older toolchains. MSW 3.0.2 requires Vite 6 or later
when Vite is present, and Vitest 5.0.3's mocker declares `msw ^2.4.9`.

## Use

```ts
import { defineConfig } from "vite-plus";
import { askr } from "@askrjs/vite";
import { askrServer } from "@askrjs/vite/server";

export default defineConfig({
  plugins: [askr(), askrServer({ entry: "./src/server/entry-server.ts" })],
});
```

`askr({ optimizeTemplates: true })` optionally hoists repeated static
`class`, `className`, and `style` literals from parsed JSX-runtime property
nodes. The optimizer never scans or rewrites unrelated strings, template
literals, or ordinary objects. JSX/TSX transform failures are reported through
Vite with the source filename and parser detail instead of falling through to a
later Vite+ build stage.

## Responsive images

Responsive image processing is opt in and requires the optional `sharp` peer:

```bash
npm install -D sharp@^0.35.6
```

```ts
// vite.config.ts
export default defineConfig({
  plugins: [askr({ images: true })],
});
```

```tsx
import { Image, image } from "@askrjs/vite/image";

const hero = image(new URL("./hero.jpg", import.meta.url));

<Image image={hero} alt="Mountain ridge" sizes="(min-width: 60rem) 50vw, 100vw" />;
```

The build emits content-hashed AVIF, WebP, and source-format variants at
320, 640, 960, 1280, and 1920 pixels without upscaling. Defaults are AVIF 50,
WebP 75, JPEG 82, and lossless PNG; plugin defaults and each declaration can
override widths, formats, and quality. Per-image `fit: "cover"` declarations
must also provide an `aspectRatio` and may provide a crop `position`.

`Image` requires `alt`, includes intrinsic dimensions, forwards ordinary image
attributes, and does not choose eager or lazy loading for the application. SVG,
animated, unsupported, and already-small declarations pass through unchanged.
Only files explicitly declared with `image(new URL(..., import.meta.url))` are
processed; `public/` and undeclared files are never rewritten.

A module that declares images needs a `from "@askrjs/vite/image"` clause.

In `.js`, `.jsx`, `.ts` and `.tsx` modules, every call of the `image` imported
from the package, directly, by an alias or through a namespace, is a
declaration. Its first argument is `new URL("./file", import.meta.url)` with a
literal path, and the optional second is an object literal of literal values,
which may end in `as const` or `satisfies ImageOptions`. A call with options the
build cannot read or a missing file is an error that names the file, line and
column. A computed path is such an error only in client builds, not in SSR
builds or in dev and tests. A client build also warns when the first argument is
not a `new URL(...)`.

Any other `image(...)` or `x.image(...)`, such as one imported through a barrel
file, is processed only when written as
`image(new URL("./file", import.meta.url), { ... })`, without comments or extra
trailing commas. A name declared in the same file is left alone. If such a call
cannot be built, a bare `image` imported from another module fails the build;
anything else only warns.

Other formats, such as `.vue`, `.svelte` or `.mdx`, and modules that do not
parse, are searched as text: only `image(...)` and `x.image(...)` are found,
with trailing commas for the package's own import. A quote or apostrophe earlier
in the file, for example in a template, can hide a declaration, and the call
then fails in the browser. The build does not fail. In other formats it warns,
but only when it finds no declaration at all in the file; a script file that
cannot be parsed never gets that warning. Move such declarations to a `.js` or
`.ts` module.

The client build writes checked metadata below
`node_modules/.cache/@askrjs/vite/images`. Run it before direct Node SSR/SSG
imports so the server uses exactly the URLs and dimensions emitted by Vite.
Missing or stale metadata fails with an instruction to rebuild.

## Development hosts

Page requests to the `askrServer()` dev server follow Vite's host rules. Loopback
names, `*.localhost` and IP addresses are always accepted; add other names to
`server.allowedHosts`.

## Document ownership

Vite is the sole owner of the HTML document. A server-rendered template must
contain exactly one head marker and one app marker:

```html
<head>
  <meta charset="UTF-8" />
  <!--askr-head-->
</head>
<body>
  <div id="app"><!--askr-app--></div>
</body>
```

The server plugin validates both markers. It preserves application-authored
head content, injects only normalized Askr-owned title, meta, link, and JSON-LD
nodes at the head marker, patches the existing `html` language and direction,
and composes the app response between the template prefix and suffix without
buffering the full Web stream. Internal coordination headers are not sent to
the browser.

## When To Use It

- In `vite.config.ts` for any app that uses `@askrjs/askr`
- When you want the Askr JSX and template transforms
- When you are scaffolded from an Askr starter and need to understand the plugin boundary

## 0.5.0 migration reference

See the [migration guide](docs/migration-0.5.0.md) and [complete public API review](docs/0.5.0-public-api.md) for the canonical plugin, server and image entry points.
