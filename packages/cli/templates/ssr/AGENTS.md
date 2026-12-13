# {{appName}}

This is a strict TypeScript, ESM-only Askr SSR application.

## Architecture

- `src/routes.tsx` owns the shared `createRouteRegistry()` result.
- `src/entry-server.tsx` exports a composed `ServerApp` using `@askrjs/server/askr`.
- `index.html` is the only document source and contains exactly one `<!--askr-head-->` marker and one `<!--askr-app-->` marker.
- `@askrjs/vite/server` owns development and production document composition.
- `server.ts` only starts the production app through `@askrjs/node`.
- `src/main.tsx` hydrates server HTML or starts the SPA when no fragment is present.

Do not add Express, a `render(url)` convention, inline document markup, or manual marker replacement to application code.

## Commands

```bash
npm run dev
npm run build
npm run preview
npm test
npm run typecheck
vp lint
npm run fmt
```

Use askr-ui primitives for interactive controls, `--ak-*` theme tokens for styling, and preserve the shared server/browser route registry.

Use `onClick` on native `<button>` elements and `onPress` on `<Button>` from `@askrjs/ui`. Both handle mouse, touch, and keyboard activation.

## Recovery and completion

- Run `vp lint --fix` to apply safe source fixes.
- Resolve remaining semantic diagnostics deliberately.
- Run `vp run check` before declaring work complete. It runs Vite+ lint with the Askr rules, then runs type checking, tests, and build.
