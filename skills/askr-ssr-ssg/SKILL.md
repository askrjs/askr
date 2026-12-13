---
name: askr-ssr-ssg
description: "Fix Askr server rendering, deferred responses, hydration mismatches and parameterized static output. Use for missing HTML, mismatched initial content or incomplete static sites."
license: Apache-2.0
---

# Askr SSR, hydration and static pages

Decide when the answer is known. Public content known at build time can
be generated. Request-specific identity belongs in SSR. Content needed
only after interaction can wait for the browser.

## Bad

The static docs build registers `/docs/{slug}` and expects the router to
discover every slug. The component awaits a fetch during render. A route
pattern supplies no page inventory, and Askr renders components synchronously.

## Good

Expand public parameters with `entries`. Supply the data before render.
This small site can read its content synchronously from a shared catalog.

```tsx
import { createRouteRegistry, route } from "@askrjs/askr/router";

const titles = new Map([["intro", "Introduction"], ["setup", "Setup"]]);

export const registry = createRouteRegistry(() => {
  route("/docs/{slug}", ({ slug }) => <h1>{titles.get(slug) ?? "Unknown document"}</h1>, {
    entries: () => Array.from(titles.keys(), slug => ({ slug })),
  });
});
```

The component receives `slug` directly. A loader gets `params.slug`. Fetch
remote content during the build or in a supported loader before synchronous
rendering. Keep `siteUrl`, rendered canonical links and sitemap
rules consistent. Excluding a page from a sitemap does not make it private.

## Trace a mismatch in order

1. Compare the raw response with the matched URL, status and identity.
   Use the same route definitions for the browser and server. Keep
   request data isolated. Await critical loader data. For deferred content
   use `defer` with `Resolve` and forward `result.stream ?? result.html`
   from `renderRouteRequest` so patches reach the client.
2. Compare the first browser render with that document. Use `hydrateSPA`
   to adopt markup. Check locale, time zone, IDs, initial theme, serialized
   loader data and the app root. Avoid reading browser globals or starting
   an async resource in a server render.
3. Compare the page after commit. Trigger a real interaction and navigate
   away and back. Verify style adoption and exactly one action per click.
   For static pages, open each generated URL directly and try an unknown slug.
