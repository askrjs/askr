---
name: askr-project-structure
description: "Place or split Askr application code across route registries, layouts, features, adapters, server modules and shared components. Use when responsibilities are tangled or duplicated."
license: Apache-2.0
---

# Askr project structure

Start from the nearest working feature and trace its imports. The registry
passed to boot tells you whether this app uses `pages/_routes.tsx`,
`router.tsx` or another arrangement. Preserve that convention.

## Bad

A shared `CustomerTable` reads the current route, imports a generated
client, opens its own archive dialog and redirects after saving.
The read-only dashboard now pulls in the archive workflow. Reusing the
table requires a router and a simulated backend.

## Good

Keep the archive decision in the customer feature. Pass rows and a
specific action callback to the table. The dashboard can omit the action.
In an app that already uses feature directories, this split keeps the
archive behavior local.

```text
pages/app/customers.tsx               route inputs and page composition
features/customers/customer-list.tsx  selection, archive and recovery
features/customers/customer-table.tsx customer columns and row controls
adapters/customers.ts                 HTTP result to domain value
```

Use only the files the feature needs. A small page can compose a read
and a view locally. Extract the adapter when transport
details obscure the workflow. Extract a shared table only when two
features really need the same behavior.

## Check the import direction

- Persistent navigation belongs in the layout common to its pages.
  Moving its state into a leaf makes sibling navigation reset it.
- Keep browser-safe schemas and descriptors available to both entries.
  Import database clients, provider configuration and action handlers
  only through the server composition root.
- Keep generated output separate from hand-written mapping so regeneration
  can replace the entire generated directory.
- Test a pure transform beside its domain contract. Test a screen through
  its public behavior. If the display component needs a live server just
  to show two rows, trace the dependency back to the boundary.
