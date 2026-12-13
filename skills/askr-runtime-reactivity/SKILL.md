---
name: askr-runtime-reactivity
description: "Implement or debug Askr local state, derived values, scope, keyed rows and render order. Use for stale selections, state moving between rows, or a component losing its place across renders."
license: Apache-2.0
---

# Askr reactivity

Reproduce with two instances, then change one input at a time. Find the
read that should update, the write that should cause it, and the identity
that should survive. Inspect the installed `@askrjs/askr` types before
assuming a JSX prop accepts a getter.

## Bad

Select the second button by saving its position with `choose(1)`. Sort
the list. A different record now occupies position 1 and appears pressed.
Keying the DOM by ID alone cannot repair a selection stored by position.

## Good

Use the row ID twice. `by` keeps the button attached to its record during
a reorder. `selected(row.id)` tells that button whether it is pressed.

```tsx
import { selector, state } from "@askrjs/askr";
import { For } from "@askrjs/askr/control";

type Row = { id: string; label: string };

export function ChoiceList({ rows }: { rows: Row[] }) {
  const [chosen, choose] = state<string | null>(null);
  const selected = selector(chosen);
  return (
    <For each={rows} by={row => row.id}>
      {row => (
        <button type="button" aria-pressed={selected(row.id)}
          onClick={() => choose(row.id)}>
          {row.label}
        </button>
      )}
    </For>
  );
}
```

## Diagnose by symptom

- **A branch change shifts state.** Compare positional calls across all
  render paths, including early returns. Keep the same kinds in the same
  order. Swapping two state calls can silently swap values. Mount a child
  for a conditional lifetime. Give per-row behavior a keyed child.
- **A write has no visible effect.** Read `chosen()` in the reactive view.
  Pass `chosen` itself to a source consumer. Use a setter updater for a
  transition from the previous value. To store a function, use
  `setFormatter(() => nextFormatter)`. Group interdependent writes with
  `batch`. Keep render and `derive` calculations free of writes.
- **Focus or drafts jump on sort.** Keep each `by` result unique, non-null
  and stable in both value and type. Replacing a record with the same key
  should update its fields in place. Removing the key ends its row lifetime.
  Decide separately what should happen to selection when a record disappears.
- **Two trees affect each other.** Define a shared scope identity with
  `defineScope(defaultValue)`, supply its `value` at the common ancestor,
  and call `readScope(Scope)` during render. Keep mutable cells per owner.

Check reorder, same-key replacement, removal and remount. Assert the
selected record, focus and draft values. A render count alone cannot tell
you whether identity was preserved.
