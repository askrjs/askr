---
name: askr-mental-model
description: "Explain how Askr renders, tracks reads, and owns data. Use when someone is learning Askr or choosing between a loader, resource, query, action, and mutation."
license: Apache-2.0
---

# Askr mental model

Start with one user-visible fact. Ask who can change it, how long it must
survive, and which other readers must see the change. Follow the existing
app's entry point and installed package exports. An app can use just a
subset of the platform.

## Choose the narrowest owner that meets those requirements

| Requirement | Askr contract |
| --- | --- |
| User opens a panel in this component | `state` from `@askrjs/askr`. Read the cell by calling it. |
| Value can be computed from current inputs | Compute in render. Use `derive` for a tracked calculation, `selector` for keyed membership. |
| Back, reload or a link must restore the choice | Represent it in route params or search. Edit a draft locally only while it differs from the URL. |
| Data needed to resolve the route, including server rendering | Route `loader` with `routeData` or an ancestor loader with `layoutData`. |
| Client widget can load independently | `resource` from `@askrjs/askr/resources`. Its owner controls cancellation. |
| Multiple readers share a keyed result | `defineQuery` and `createQuery` from `@askrjs/askr/data`. Include the audience in the key. |
| Native form must survive disabled JavaScript | Declared page action and `ActionForm` from `@askrjs/askr/actions`, with a server handler. |
| Client starts a write through an adapter | `createMutation`. Coordinate affected reads after success. |

## Bad

Move `const open = state(false)` above the `Notes` component so its button
and panel can both reach it. The module runs before a component owns the
cell. Askr rejects the call before either control renders.

## Good

Create the cell inside `Notes`. Its button and panel share one value, and
each copy of `Notes` can open independently.

```tsx
import { state } from "@askrjs/askr";

export function Notes() {
  const open = state(false);
  return (
    <section>
      <button type="button" aria-expanded={open()} onClick={() => open.set(v => !v)}>
        Notes
      </button>
      {open() ? <p>Changes are saved on submit.</p> : null}
    </section>
  );
}
```

Trace a click. The handler writes the cell, then both reads of `open()`
reflect the new value. Render two instances and toggle one. Check that its
panel appears, its button reports expanded, and the other stays collapsed.

If several answers fit, give one concrete tradeoff. For example, an account
page may preload a query so the server and a sibling widget can reuse the
same data. Adding a second resource would introduce a second request and
an independent refresh path.
