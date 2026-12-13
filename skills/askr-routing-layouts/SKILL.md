---
name: askr-routing-layouts
description: "Add or debug Askr pages, nested shells, route loaders, typed search, navigation and fallbacks. Use for a missing outlet, a remount on navigation or Back restoring the wrong state."
license: Apache-2.0
---

# Askr routes and layouts

Find the registry passed to `createSPA` or `hydrateSPA` and its server or
static counterpart. Extend that registration before boot. In an existing
app, add the branch to its registry callback.

## Bad

Put `route("/settings", Settings)` beside `route("/projects/{id}", Project)`
inside a layout group. The two routes share a layout, but neither owns
the other. A direct visit to `/projects/42/settings` misses both routes.

## Good

Let `page` own the project path and render the active child in its
`Outlet`. An empty suffix selects the overview. The relative child
`"settings"` keeps the project ID and the same shell.

```tsx
import { createRouteRegistry, fallback, group, index, Outlet, page, route }
  from "@askrjs/askr/router";

function ProjectShell() {
  return <main><h1>Project</h1><Outlet /></main>;
}

export const registry = createRouteRegistry(() => {
  group({ layout: ({ children }) => <div class="workspace">{children}</div> }, () => {
    page("/projects/{id}", ProjectShell, () => {
      index(() => <h2>Overview</h2>);
      route("settings", () => <h2>Settings</h2>);
      fallback(() => <p>Unknown project section</p>);
    });
  });
  fallback(() => <main>Page not found</main>);
});
```

- `group` adds inherited behavior without a path or a new fallback scope.
  A layout renders `children`. A `page` consumes a path and renders
  `Outlet`. Use relative child paths, an explicit `index` and one page
  level. Model deeper paths with relative routes or pathless groups.
- Put required leaf data in a loader and read `routeData()`. For shared
  layout data pass the same loader function to `layoutData(loader)`.
  For reusable query data use `preload` to warm the existing definition.
  Forward the provided abort signal. Keep rendering synchronous.
- Read the URL via `currentRoute()`. For typed links preserve the route
  reference and build destinations with `to`. Use `Link` for navigation
  and `navigate` for imperative transitions. `updateRouteQuery` changes
  search without rerunning loaders. Navigate when new search requires a load.
- Distinguish unmatched paths from a matched route's `error` or `forbidden`
  state. Check inherited access rules on the fallback as well.

Open the child directly, visit the index and use Back. Verify the shared
shell retains intended state, changing the project cannot show stale
project data, and an unknown child and an unknown root reach different
fallbacks.
