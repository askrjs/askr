# Reactive control flow

`<For>` keeps stable rows by key. Each row is a child scope that keeps its DOM
and local state for as long as its key stays in the list. The `children`
callback reruns an existing row, without remounting it, when:

- the row's item is replaced by a different value. Reusing the same object for
  an unchanged item skips its row;
- the parent component rerenders and passes a new row callback, so the row
  renders with the latest closure (an inline arrow is a new callback on every
  parent render);
- a reactive value that the callback read directly, such as a parent `state()`
  getter, changes. The read subscribes the row, not the parent.

Whatever causes the rerun, the row renders its latest item. The callback receives
the original value from the list, so it can be found by identity:

```tsx
<For each={todos} by={(todo) => todo.id}>
  {(todo) => (
    <button onClick={() => setTodos(todos().filter((other) => other !== todo))}>
      Delete {todo.title}
    </button>
  )}
</For>
```

Treat items as read-only. Assigning to one changes the source object without
updating the row; replace the item in the list, use a [`store()`](../core/runtime.md)
for records edited in place, or keep per-row values in `state()` inside the
callback.

An item is a snapshot: replacing it does not change the object a row already
received. The rerun gives handlers, bindings, and child components the new item,
but `task()`, timers, and other code that runs once per row keep the one they
captured. A saved item, such as the selected record, also stops matching its
replacement. Store the key instead and look up the current item:

```tsx
const [selectedId, setSelectedId] = state<string | null>(null);
const selected = () => todos().find((todo) => todo.id === selectedId());
```

An update that recreates every object, such as a refetch, reruns every row. To
skip the rows whose data did not change, reuse the previous object for them
before setting the list.

Keys passed to `by` must be stable, non-null, and unique within the list. Keys
are compared by identity, so `1` and `'1'` are different keys: changing a key's
type remounts that row. Every build throws a descriptive error for a null,
undefined, or duplicate key, because rows are addressed by key and reconciling
them would silently drop or merge rows. The error is raised while the list
renders or updates, so the nearest `<ErrorBoundary>` around the `<For>` renders
its fallback, including when the list sits inside a `<Show>` or `<Case>` branch;
without one, the error propagates from the render or scheduler flush.

## Identity of children without a key

A child without a `key` is identified by where it is written and by its type.
Children written in one JSX element or fragment each have a place, and an empty
place still counts, so a conditional child can come and go without moving the
state or DOM of its siblings:

```tsx
<form>
  {showName() ? <input name="name" /> : null}
  <input name="email" />
</form>
```

The email input keeps its typed text, focus and selection while the name input
appears and disappears. The two branches of `{a ? <input /> : null}{a ? null :
<input />}` are different places, so they are different inputs.

The items of an array, such as a `map()` result or an array that a component
builds and returns, share the place of the array. Among themselves they are
matched by type, in order, so give list items a `key`. The same holds
for children that a component sometimes filters, maps or spreads: they are
matched by type, in order, below that place.

When a component returns JSX of a different shape and a child's place no longer
exists, the child continues at a new place with a child of the same type, in
order. It does not move into a place that still exists but is empty or holds
something else. To move a child between places of one JSX element, such as
from one side of another child to the other, give it a `key`.

## Selected-row state

Use `selector()` for a keyed membership test. Only rows whose membership
changes need to update:

Passing a new comparator function on a later render invalidates all readers,
since any row's membership may have changed. Keep the comparator stable when
practical.

```tsx
import { selector, state } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';

const ITEMS = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

export function Navigation() {
  const [selected, setSelected] = state('a');
  const isSelected = selector(() => selected());

  return (
    <>
      <button onClick={() => setSelected('c')}>Choose C</button>
      <For each={ITEMS} by={(item) => item.id}>
        {(item) => (
          <a data-active={isSelected(item.id) ? 'true' : 'false'}>{item.id}</a>
        )}
      </For>
    </>
  );
}
```

`selector()` is declared during component render and can be called from each
row. It tracks the source once and exposes a predicate for each item key.

## Updating one DOM property

When the row itself does not need to rerun, use a function-valued prop (a
thunk). The renderer reevaluates the property when its reactive source changes:

```tsx
<For each={ITEMS} by={(item) => item.id}>
  {(item) => (
    <li data-active={() => (selected() === item.id ? 'true' : 'false')}>
      {item.id}
    </li>
  )}
</For>
```

## Parent values in row callbacks

A value the parent computes during render and captures in the row callback
reaches existing rows on the next parent render:

```tsx
const current = selected();

<For each={ITEMS} by={(item) => item.id}>
  {(item) => <li data-active={item.id === current ? 'true' : 'false'} />}
</For>;
```

This is correct but broad: the parent rerenders because it read `selected()`,
and every row reruns with the new closure. Reading `selected()` inside the
callback instead leaves the parent alone but still reruns every row that read
it. Prefer `selector()` or a thunk prop when only a few rows or one property
should update. When rows do not depend on parent render values, pass a stable
callback (declared outside the component) so unrelated parent renders do not
rerun them.

Keys still need to be stable; use `byIndex` only when positional identity is
intentional.

## Testing the contract

This repository's Vitest/jsdom test harness can mount this component. Keep the
state update and the row assertion in the same test so a row that did not
update cannot pass unnoticed:

```text
const active = () =>
  [...document.querySelectorAll('[data-active="true"]')].map(
    (node) => node.textContent
  );

expect(active()).toEqual(['a']);
document.querySelector('button')?.dispatchEvent(new MouseEvent('click'));
await waitForNextEvaluation();
expect(active()).toEqual(['c']);
```

`waitForNextEvaluation()` is provided by the repository test setup; it is not
part of the published `@askrjs/askr` package.

## Control flow composes like any component

`<For>`, `<Show>`, and `<Case>` are components with their own lifetimes. They
never claim hook slots in the component that renders them, so ordinary
JavaScript can decide whether they render:

```tsx
function Rows() {
  if (loading()) return <Spinner />;

  return (
    <div>
      {open() ? (
        <For each={items} by={(item) => item.id}>
          {(item) => <Row item={item} />}
        </For>
      ) : null}
      {sections().map((section) => (
        <Show key={section.id} when={section.visible}>
          <Section section={section} />
        </Show>
      ))}
    </div>
  );
}
```

A control reads getter sources in its own render: with `when={open}` or
`each={items}` (the getter, not its value), a change re-renders only the
control. A value such as `when={open()}` is read by the parent, so the parent
re-renders. Two controls in the same
position with different sources share one instance, as any component does; give
them different `key`s when their state must not carry over.
