---
name: askr-migration-react
description: "Port a React component, hook or route to Askr while preserving behavior. Use when translating effects, context, controlled inputs or React-specific dependencies."
license: Apache-2.0
---

# React to Askr migration

Write down what the existing interaction guarantees. Keep the external
contract stable while changing one owner at a time. In a mixed project,
identify which renderer owns the DOM subtree and where the TSX transform
changes. Leave unrelated React entry points alone.

## Bad

A React search page keeps `rows` and `filteredRows` in separate state
and copies between them in an effect. Translating that effect to a
watcher gives the same value two owners and briefly shows the old rows.

## Good

Keep the search term local and derive the visible rows from current inputs.
Use domain keys so a row retains its identity as the list changes.

```tsx
import { derive, state } from "@askrjs/askr";
import { For } from "@askrjs/askr/control";

export function Search({ rows }: { rows: { id: string; label: string }[] }) {
  const term = state("");
  const visible = derive(() => {
    const needle = term().trim().toLowerCase();
    return rows.filter(row => row.label.toLowerCase().includes(needle));
  });
  return (
    <section>
      <label>Find <input value={term()} onInput={(event: Event) =>
        term.set((event.currentTarget as HTMLInputElement).value)} /></label>
      <ul><For each={visible()} by={row => row.id}>{row => <li>{row.label}</li>}</For></ul>
    </section>
  );
}
```

## Translate the remaining effects by purpose

- Mount and teardown: `task` with a returned cleanup. For an event target
  use `on(() => window, ...)` from `@askrjs/askr/resources`.
- Synchronizing an external system: `watch(term, callback)`. Pass the
  accessor, use the callback's signal and account for the initial call.
- Loading data: route loader for required page data, `resource` for a
  component-owned read, `createQuery` for shared keyed results.
- Context: declare `defineScope(defaultValue)` once and call
  `readScope(Scope)` in the consuming component.
- Navigation: register leaves in the existing Askr registry. Preserve
  deep links, history and any layout state that should survive transitions.

Compare typing, changing props while the filter is active, clearing,
keyboard focus and unmount cleanup against the original behavior.
