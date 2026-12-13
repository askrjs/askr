# {{appName}}

Client-side SPA built with Askr, askr-ui, and askr-themes.

## Agent Workflow

- Read `package.json`, `src/main.tsx`, `src/router.tsx`, the nearest route file, and the nearest feature folder before editing.
- Use Askr skills in this order when scope is unclear: `askr-app-builder`, `askr-mental-model`, `askr-project-structure`, then the specialized skill for the touched surface.
- Prefer the smallest change that matches the existing route, feature, shell, and style conventions.
- Validate with the narrowest relevant executable check first, then widen only if needed.

## Commands

```bash
npm run dev        # Vite dev server with HMR (port 5173)
npm run build      # Production build to dist/
npm run preview    # Serve production build locally
npm test           # Vitest (jsdom)
npm run typecheck  # tsc --noEmit
vp lint       # Vite+ lint
npm run fmt        # Vite+ format
```

## Architecture

- **Framework:** Askr - actor-backed, fine-grained reactive UI. No virtual DOM.
- **Components:** askr-ui headless components (Button, Accordion, Toggle, Input, etc.). Use `asChild` for polymorphism and `data-slot` attributes for styling hooks.
- **Styling:** askr-themes CSS via `[data-slot]` selectors. Keep `src/styles.css` as a thin entrypoint and organize styles in `src/styles/*` using layers (reset/tokens/theme/layout/components).
- **Routing:** `src/router.tsx` creates the registry; `src/routes/` composes `group()` and `route()` declarations. Use `currentRoute()` inside components and navigate with `<Link href="...">`.
- **State:** Prefer `const [value, setValue] = state(initial)`. Read with `value()`, update with `setValue(...)`. `derive()` for computed values. `resource()` for async data.
- **Data flow:** Keep sample data in `src/lib/mock-data.ts`, not inline in pages. Read async data with `resource()` and keep mock mutations in the same lib boundary.
- **Preferences:** Keep persistent appearance/session helpers in the lib boundary and initialize at app bootstrap.
- **Vite plugin:** `askr()` from `@askrjs/vite` handles JSX transform - no manual esbuild config needed.

## Do Not Invent By Default

- React hooks, React Router patterns, or `useEffect`-style data loading.
- Generic query-client or global-store abstractions when `resource()`, `createQuery()`, or `createMutation()` already fit.
- App-local `Button`, `Card`, `Panel`, `Sidebar`, `Navbar`, `EmptyState`, `HStack`, or `VStack` clones before checking `@askrjs/ui` and `@askrjs/themes`.
- Route-local API clients or DTO mapping inside page components.

## File Structure

```
src/
  main.tsx
  router.tsx
  routes/
    index.ts
    auth.ts
    auth-config.ts
    public.ts
    workspace/
      index.ts
      accounts.ts
  pages/
    _layout.tsx
    home.tsx
    not-found.tsx
    auth/
      _layout.tsx
      login.tsx
    workspace/
      _layout.tsx
      dashboard.tsx
      settings.tsx
      accounts/
        index.tsx
  components/
    app-sidebar.tsx
    app-header.tsx
    stat-card.tsx
    data-table.tsx
    empty-state.tsx
    page-header.tsx
  features/
    accounts/
      account-table.tsx
      account-filters.tsx
  lib/
    mock-data.ts
    format.ts
    routes.ts
  styles.css
  styles/
    reset.css
    tokens.css
    theme.css
    layout.css
    components.css
tests/               # Vitest tests
```

## Conventions

- TypeScript strict mode, ESM-only
- JSX import source: `@askrjs/askr`
- Prefer `@askrjs/ui` components for interactive elements.
- Use `onClick` on native `<button>` elements and `onPress` on `<Button>` from `@askrjs/ui`. Both handle mouse, touch, and keyboard activation.
- Prefer composed components from `src/components/*` for app surfaces like panels, headers, tables, and empty states
- Style with tokens; avoid hardcoded non-theme colors in component classes
- Keep spacing on a strict rhythm: 4/8/16/24/32/48
- Keep typography to a small semantic scale (title/section/body/muted)
- Prefer subtle borders over heavy shadows or decorative effects
- Ensure consistent hover/focus-visible/disabled/empty/error treatment across components
- Vite+ format and lint enforced

## Validation

- Run the narrowest relevant test first.
- Run `npm run typecheck` for type-sensitive changes.
- Run `npm run build` when app boot, routing, or packaging changes.
- Confirm loading, empty, error, stale, and pending states remain truthful for user-visible flows.
- Run `vp lint --fix` to apply safe source fixes.
- Resolve remaining semantic diagnostics deliberately.
- Run `vp run check` before declaring work complete. It runs Vite+ lint with the Askr rules, then runs type checking, tests, and build.
