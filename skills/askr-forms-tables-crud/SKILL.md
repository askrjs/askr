---
name: askr-forms-tables-crud
description: "Build Askr list and edit workflows, including filters, pagination, selection, conflicts, bulk actions and validation. Use for screens where drafts and saved records must stay distinct."
license: Apache-2.0
---

# Askr forms and tables

Start with the record ID. Decide which values belong to the URL, the
confirmed server record, the local draft and the pending operation.

## Bad

Open the editor for row 3. Store `selectedIndex = 3` and copy the latest
query result into the form on every refresh. When a new row sorts to
the top, the editor can save the wrong record. Even an unrelated refresh
can overwrite the user's typing.

## Good

Select by ID. Give the editor a lifetime tied to that ID. Initialize its
draft from the selected record once. Preserve edits across refresh and
pass the original version on save when the API supports version checks.
If another writer changed the record, offer a comparison or reload
without discarding the draft.

```tsx
import { derive, state } from "@askrjs/askr";
import { For } from "@askrjs/askr/control";

type Row = { id: string; name: string };

export function Projects({ rows, edit }: { rows: Row[]; edit: (id: string) => void }) {
  const filter = state("");
  const matches = derive(() => rows.filter(row => row.name.includes(filter())));
  return (
    <section>
      <label>Filter projects <input value={filter()} onInput={(event: Event) =>
        filter.set((event.currentTarget as HTMLInputElement).value)} /></label>
      <ul>
        <For each={matches()} by={row => row.id}>
          {row => <li><button type="button" onClick={() => edit(row.id)}>
            Edit {row.name}
          </button></li>}
        </For>
      </ul>
      {matches().length === 0 ? <p>No matching projects</p> : null}
    </section>
  );
}
```

This filter assumes a complete, successfully loaded collection. For server
pagination, send filter and sort with the request, reset the page on a
filter change and include them in the query key. Preserve shareable filters
in the URL. After deleting the last row on a page, move to a valid page.

- For a native POST use a declared page action. For an API write use a
  feature-owned mutation. Keep invalid values beside their errors. Prevent
  duplicate submits while pending and clear the draft only on success.
- Before bulk changes distinguish “this page” from “all matches.” Name
  the affected set in the confirmation. On partial success, refresh the
  successful rows and keep the failed IDs available for correction.
- Sort while editing, fail a save, retry and return to the list. Check
  the selected ID, draft, focus and confirmed row after each transition.
