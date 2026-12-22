# @askrjs/vite

Vite+ plugin for Askr JSX and template transforms.

## Usage

```ts
// vite.config.ts
import { defineConfig } from "vite-plus";
import { askr } from "@askrjs/vite";

export default defineConfig({
  plugins: [askr()],
});
```

## What it does

- Configures JSX to use the Askr runtime (`@askrjs/askr/jsx-runtime`)
- Reports attributed JSX/TSX transform failures through the build tool
- Enables dev-mode invariant stripping in production builds
- Sets up Vite+ test integration for Askr component tests
- Owns SSR document composition through `@askrjs/vite/server`
- Optionally transforms declared responsive images with `askr({ images: true })`

## SSR markers

The application `index.html` must contain exactly one `<!--askr-head-->` and
one `<!--askr-app-->` marker. Static head nodes remain in place. Only Askr-owned
metadata is inserted at the head marker, and the streamed app response is
inserted at the app marker.

## Options

```ts
askr({
  images: true,
  optimizeTemplates: true,
});
```

`optimizeTemplates` is off by default. When enabled, it parses compiled output
and hoists repeated static `class`, `className`, and `style` values only from
actual JSX-runtime props objects. Matching text in strings, template literals,
comments, and ordinary objects is outside the rewrite boundary.

Responsive images require `sharp@^0.35.6`. Import `image` and `Image` from
`@askrjs/vite/image`; declarations receive configurable widths, AVIF/WebP/source
formats, quality, and inside/cover fit. Cover requires an aspect ratio. The
client build must precede direct Node SSR/SSG so its checked image metadata is
available. See the root README for the complete example and defaults.

## Peer dependencies

Install Askr (`>=0.5.1 <0.6.0` or `^0.7.0`) and Vite+. The
[checkout starter](../examples/vite-plus/README.md) pairs Vite+ 1.11.1
with its matching core alias.

```sh
npm install @askrjs/askr
npm install -D @askrjs/vite
npm install -D -E vite-plus@1.11.1 vite@npm:@voidzero-dev/vite-plus-core@8.4.4001
```

Import `defineConfig` from `vite-plus`, use `vp dev` and `vp build`, and import
test APIs from `vite-plus/test` with `vp test`. The starter uses MSW 3.0.13.
See [test runners and API mocks](../README.md#test-runners-and-api-mocks) for
the worker setup and compatibility checks for older toolchains.

## See also

- [Askr installation guide](https://github.com/askrjs/askr/tree/main/docs/getting-started/installation.md)
- [Vite+ documentation](https://viteplus.dev)
