---
name: askr-resources-data
description: "Load a single component's client data with Askr resource(). Use for refresh, retries, cancellation, prop changes and stale responses. Shared cache keys and route prerequisites have different owners."
license: Apache-2.0
---

# Askr resources

Use a resource for an independent client read. If the first HTML needs the
answer, resolve it with a route loader or prefetch. An async resource loader
cannot run during synchronous server render. If siblings must invalidate
the same data, prefer a shared query.

## Bad

Render `read.value?.text` whenever it exists. Open document A, switch to
B, and let B fail. Askr can retain the last successful value, so the
preview can show A's text under B's title.

## Good

Return the document key with the text. Keep the text during a refresh of
that document and hide it as soon as a different document is requested.

```tsx
import { resource } from "@askrjs/askr/resources";

type Load = (id: string, signal: AbortSignal) => Promise<string>;

export function Preview({ id, load }: { id: string; load: Load }) {
  const read = resource(() => id, async (key, { signal }) => ({
    key, text: await load(key, signal),
  }));
  const current = read.value?.key === id ? read.value : null;
  return (
    <section aria-label="Preview" aria-busy={read.pending}>
      {current ? <p>{current.text || "Empty document"}</p> : null}
      {read.error ? <p role="alert">{current ? "Refresh failed" : "Load failed"}</p>
        : read.pending ? <p>{current ? "Refreshing…" : "Loading…"}</p> : null}
      <button type="button" disabled={read.pending} onClick={() => read.refresh()}>
        {read.error ? "Retry" : "Refresh"}
      </button>
    </section>
  );
}
```

The example assumes a stable adapter and one audience. Include every input
that changes the answer, such as account, locale or filter. For several
inputs use `resource(loader, [accountId, id, locale])` and match retained
results against that same identity. Dependencies compare with `Object.is`.
A fresh object each render can create a reload loop. Omitting dependencies
in the loader-only form requests a single initial load.

Forward the generation's signal through every adapter. Reject unsuccessful
HTTP responses before decoding. Return a tagged result if a valid response
can itself be null. Read the snapshot properties in render. `refresh()`
starts another generation and returns void.

## Prove the race

Start A, switch to B, then settle B before A. Check that A's signal was
aborted and its late result cannot replace B even if the adapter ignores
abort. Reject the first request and retry it. Separately fail a refresh
after success. Only a matching retained value can remain visible.
