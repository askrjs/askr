# FX API Reference

Import from `@askrjs/askr/fx`.

Timing and utility helpers are framework-independent.

`throttle` and `raf` return wrappers whose calls return `void`.
Arguments and receiver types are preserved; scheduled callback results are
discarded, including leading execution. Move result handling into the callback
instead of assigning or awaiting the wrapper result. Scheduling, coalescing,
and the existing throttle `cancel()` method is unchanged. `raf()`
also exposes `cancel()` to drop its pending frame; a later call can schedule
another frame.

## Core timing utilities

- `throttle()`
- `once()`
- `raf()`
- `idle()`
- `timeout()`
- `retry()`

For one microtask, use the platform's `queueMicrotask(fn)`. The Askr
`defer(promise)` helper belongs to `@askrjs/askr/router` and marks deferred
route data.

## Event-oriented helpers

- `debounceEvent()`
- `throttleEvent()`
- `rafEvent()`
- `scheduleTimeout()`
- `scheduleIdle()`
- `scheduleRetry()`
- `scheduleEventHandler()` (errors thrown by the wrapped handler are reported
  with `reportError()`)

`debounceEvent` waits until events have been quiet for `ms`; `throttleEvent`
runs at most once per `ms`. Both share the same leading/trailing edge rules:
with both edges enabled, a single event runs the handler once, and
the trailing call only runs when another event arrived after the leading call.
`debounceEvent().flush()` runs only a pending trailing call. When created
during a component render, or from a mounted component's `task()`, `watch()`
callback, or event handler, these wrappers are cancelled when that component
unmounts.

### Event wrappers and rerenders

Each call to `debounceEvent`, `throttleEvent`, or `rafEvent` makes a wrapper
with its own timer. When a render puts a new wrapper directly into an event prop
(`onInput={debounceEvent(200, save)}`) over an older one of the same kind on the
same element, the new wrapper takes over that timer. Nothing changes until the
render commits. A pending call runs the handler that received its event; the
next event uses the new handler and replaces the pending call. A changed delay
or edge option applies from the next event, and `cancel()` and `flush()` on the
old or the new wrapper act on the same timer.

A handler composed with `composeHandlers` or `mergeProps`, including the
composition `@askrjs/ui` does for a DOM handler you pass to a component, keeps
the timer too. When a rerender composes it differently, the timer moves only if
there is exactly one wrapper of that kind before and after; otherwise the new
wrappers start fresh. One case is
not detected: if a wrapper of yours goes away in the same render that adds a
component's own in its place, the new one takes over that timer.

These components call your handler themselves and keep the timer in the same
way:

- `onClick` and `onPress` of `<Link>`.
- `onClick` and `onPress` of `NavLink`, `Tab`, `Pill`, and `CommandPaletteLink`
  from `@askrjs/themes`.
- `onInput` of `DebouncedInput`, and `onScroll` of `VirtualList` and
  `VirtualTable` without `asChild`, from `@askrjs/ui`.

These do not take over, so a wrapper created on every render restarts its window
on every render:

- A wrapper called inside your own closure, such as
  `onInput={(event) => { save(event); ... }}`.
- `onScroll` of `VirtualList` and `VirtualTable` with `asChild`.
- A prop that is `undefined` on some render: the listener is removed, so the
  next wrapper starts fresh.
- Component props that are not DOM event props: `onPress` of `Button`,
  `ThemeToggle` and `AlertDialogTrigger`, and `onSelect`, `onValueChange`,
  `onCheckedChange`, `onOpenChange`, `onDismiss`, `onPointerDownOutside`, and
  `onRowClick`.

In those cases create the wrapper once instead, and read current values through
state getters inside it:

```tsx
const [query, setQuery] = state('');
const [debounced] = state(debounceEvent(200, () => search(query())));
const searchLater = debounced();

return (
  <input
    value={query()}
    onInput={(event) => {
      searchLater(event);
      setQuery((event.target as HTMLInputElement).value);
    }}
  />
);
```

The timer belongs to the element, so an element reused for another item shares
it: a new event there replaces the previous item's pending call. Give each item
its own `key`, or call `flush()` before switching, to keep them apart.

`scheduleTimeout`, `scheduleIdle`, and `scheduleRetry` throw when called during
render. Call them from a mounted component's `task()`, `watch()` callback, or
event handler: the pending work is then cancelled automatically when that
component unmounts. The synchronous callbacks of `on()` and `timer()` also
own the work they schedule. Handlers inside a portal belong to the component that
wrote the portal content. Handlers wrapped by `debounceEvent`, `throttleEvent`,
`rafEvent`, or `scheduleEventHandler` keep the owner of the event (or of the
component that created the wrapper) when they run later. Only the synchronous
part of the task or callback is tracked, so work scheduled after an `await`, or
outside any component, must be cancelled manually with the returned `cancel`.
Callbacks run by `scheduleTimeout` and `scheduleIdle`, and each `scheduleRetry`
attempt, run as the component that scheduled them, so work they schedule in
turn (such as a polling loop that reschedules itself) is also cancelled on
unmount. A callback whose component unmounted before it ran is skipped.
`scheduleRetry` stops without retrying when `fn` throws synchronously or does
not return a promise.
`retry()` and `scheduleRetry()` accept the same `RetryOptions` shape.
The returned handle has `cancel()` and a `result` promise. `result` resolves
to `{ status: 'success', value }`, `{ status: 'error', error }`, or
`{ status: 'cancelled' }`, so callers can inspect the terminal outcome without
an unhandled rejection. Terminal errors still reach the host error reporter.

Errors thrown by `scheduleTimeout` and `scheduleIdle` callbacks, by handlers
run later by `debounceEvent`, `throttleEvent`, and `rafEvent`, a synchronous
`scheduleRetry` throw, the rejection of its last attempt, and a throwing
`backoff` are reported with `reportError()`, like event
handler errors: a `window` `error` event fires and the rest of the scheduler
flush still runs. Hosts without `reportError()` (Node, jsdom) rethrow them from
a microtask.

`throttle(fn, ms, { leading: false })` waits the full `ms` after an idle gap
before running the trailing call.

```tsx
function Toast() {
  task(() => {
    scheduleTimeout(3000, dismiss); // cancelled if Toast unmounts first
  });
  return <button onClick={() => scheduleTimeout(500, flash)}>Flash</button>;
}
```

## Related

- [API Overview](api.md)
