# SSR and Event Handlers

This guide explains how event handlers work with Server-Side Rendering (SSR) in Askr.

## Key Principles

### 1. Event Handlers Are Client-Only

Event handlers are **not serialized** to HTML during SSR:

```tsx
// Component
function Button() {
  return <button onClick={() => console.log('Clicked')}>Click</button>;
}

// Server output
<button>Click</button>;
// No onclick attribute in HTML
```

This is **intentional** and follows web standards:

- **Security**: Prevents XSS attacks via malicious handler code
- **Performance**: Reduces HTML payload size
- **Standards**: JavaScript functions can't be serialized safely

### 2. Event Listeners Attach During Hydration

Listeners are attached when the client hydrates:

```tsx
// Server: Renders static HTML
const html = renderToStringSync(() => <Button />);
// Output: <button>Click</button>

// Client: Attaches event listener during hydration
import { createIsland } from '@askrjs/askr/boot';
await createIsland({ root: container, component: Button });
// Now the button is interactive
```

### 3. Discrete Interactions Replay During Hydration

`hydrateSPA()` installs a temporary root capture before its first asynchronous
startup step. Clicks, pointer events, key events, input/change events, and form
submissions that arrive before hydrated listeners commit are held and replayed
in order once the matching server DOM becomes interactive. The original event
is stopped while it is queued, so an interaction runs once rather than once
before and once after hydration.

Queued `input` and `change` events retain the input or textarea value, checkbox
and radio checked state, and select option selections from each event. Hydration restores that
state before each handler runs, so ordered edits followed by a queued submit
observe the latest edit even if hydration wrote the initial value. Events for
controls removed during hydration are discarded. File input values are not
restored. Aborting replay also discards any remaining queued interactions.

Keys keep the browser behaviour that does not depend on handlers: Tab moves
focus (and is not replayed), arrow keys, Home, End, Page Up, Page Down and
Escape act natively, shortcuts with Ctrl, Meta or Alt stay with the browser, and
editable text and date inputs, textareas and `contenteditable` elements accept
typing and deletion, including through an input method. Those key events other
than Tab are still replayed, and a later handler cannot retroactively cancel
what already happened. Pointer presses are not canceled either, so a click moves
focus at once; the click itself is held and replayed. This also means that a
`pointerdown` handler cannot keep focus where it is, by calling
`preventDefault()`, for a press made during hydration. Presses on the text of a
`<label>` are the exception: they are canceled, so that the replayed click still
reaches its control, and a text control, textarea or date control is focused at
once. A press on a link, button or other interactive content inside a label is
its own. A native drag
replays `pointercancel` after `pointerdown`.

Enter and Space that would activate or submit are canceled while queued. After
the key handlers have replayed, and unless one called `preventDefault()`, Askr
does what the browser would have: it clicks the button or link or the form's
default button, submits a form without one from its only text field (date and
time fields do not count), or toggles
the checkbox or radio. Space acts when the key is released, so not if focus has
moved away. A replay that throws is reported and the rest still run.

Replayed form submissions retain their original `SubmitEvent.submitter`, so
handlers can distinguish the submitted button's `name` and `value`. The
original submitted control remains available if hydration replaces that
control while retaining the form. A queued submission is made again with
`requestSubmit()`, so it validates and submits the form unless a handler cancels
it. If hydration made its button a plain one, the form is submitted without it. A
submission whose button hydration replaced only reaches the handlers.

With `deferBelowFold`, a discrete interaction inside a deferred boundary
activates that boundary immediately and then replays against its committed
listeners. Scroll and idle activation continue to work as before. Elements
matched by `skipSelectors` are permanently static and are excluded from replay,
so their native progressive-enhancement behavior is not intercepted.

### 4. State Initializes Correctly

State values ARE rendered in SSR:

```tsx
function Counter() {
  const [count] = state(0);
  return <div>{count()}</div>;
}

// Server output
<div>0</div>;
// State value is preserved
```

During hydration, the state value is re-initialized and the DOM is preserved.

## Usage Patterns

### Basic Event Handler

```tsx
import { state } from '@askrjs/askr';

function ClickCounter() {
  const [count, setCount] = state(0);

  return (
    <div>
      <p>Count: {count()}</p>
      <button onClick={() => setCount(count() + 1)}>Increment</button>
    </div>
  );
}
```

**Server output:**

```html
<div>
  <p>Count: 0</p>
  <button>Increment</button>
</div>
```

**After hydration:** Button becomes interactive, clicks increment the counter.

### Form Handling

```tsx
function LoginForm() {
  const [username, setUsername] = state('');
  const [password, setPassword] = state('');

  const handleSubmit = () => {
    console.log('Submit:', { username: username(), password: password() });
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      <input
        type="text"
        value={username()}
        onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
      />
      <input
        type="password"
        value={password()}
        onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
      />
      <button type="submit">Login</button>
    </form>
  );
}
```

**Server output:**

```html
<form>
  <input type="text" value="" />
  <input type="password" value="" />
  <button type="submit">Login</button>
</form>
```

**After hydration:** Form becomes fully interactive with two-way binding.

### Progressive Enhancement

For critical forms, use native HTML form submission as fallback:

```tsx
function EnhancedForm() {
  return (
    <form action="/api/submit" method="POST">
      <input name="email" type="email" required />
      <button type="submit">Subscribe</button>
    </form>
  );
}
```

This works without JavaScript. After hydration, you can enhance with client-side validation:

```tsx
function EnhancedForm() {
  const handleSubmit = (e: Event) => {
    e.preventDefault();
    // Client-side validation and AJAX submission
  };

  return (
    <form action="/api/submit" method="POST" onSubmit={handleSubmit}>
      <input name="email" type="email" required />
      <button type="submit">Subscribe</button>
    </form>
  );
}
```

## Hydration Workflow

### 1. Server Renders HTML

```typescript
import { renderToStringSync } from '@askrjs/askr/ssr';

const html = renderToStringSync(() => <App />);
// Outputs static HTML with state values, no event listeners
```

### 2. Client Receives HTML

Browser downloads and displays the HTML. The page is visible but **not interactive yet**.

### 3. JavaScript Loads

```html
<script type="module" src="/app.js"></script>
```

### 4. Hydration Runs

```typescript
import { createIsland } from '@askrjs/askr/boot';

await createIsland({
  root: document.getElementById('app')!,
  component: App,
});
```

During hydration:

1. **Match server HTML**: Verify client render matches server
2. **Attach listeners**: Add event handlers to elements
3. **Initialize state**: Re-create state variables
4. **Preserve DOM**: Reuse existing elements (no re-render)

### 5. Page Becomes Interactive

Users can now interact with buttons, forms, and other controls.

## Hydration Mismatches

### What Are Hydration Mismatches?

A hydration mismatch occurs when server HTML doesn't match client-rendered HTML:

```tsx
// NO Bad - causes mismatch
function BadComponent() {
  return <div>{Date.now()}</div>;
}
```

**Server output:** `<div>1709251200000</div>`  
**Client render:** `<div>1709251201000</div>`  
**Result:** Mismatch error, DOM replaced

In development (or with `hydrate: { verifyMarkup: true }`), `hydrateSPA()`
reports a mismatch with a `Hydration mismatch detected` error in two cases:

- the server HTML differs from a fresh server render of the route (stale or
  edited markup, different data), checked before hydration starts; and
- the server HTML differs from what the client renderer produces while
  hydrating it (an SSR/client renderer divergence). The client markup is
  compared when the hydration commit finishes and again after the work it
  scheduled settles (error boundary fallbacks, portal retirement); a match at
  either point passes. Updates the application makes after the commit, such as
  a ref callback adopting a persisted preference, are therefore not reported.
  The client has already reconciled the DOM at that point.

Both comparisons ignore comments and renderer bookkeeping attributes, and
compare `style` attributes by their parsed declarations, so the server's
`color:red;` and the DOM's `color: red;` are equal. The client-output check is
skipped for a page hydrated at a different query or hash than it was rendered
for. Portal content is included in the client-output check. A streamed response
puts portal content where its `Resolve` is, so for such a page the server HTML
is compared with a server render streamed alike, and the client output with a
whole one. Selective hydration skips that check while deferred regions remain.

On a streamed page with portals, the check can still report a difference that is
not there when an `ErrorBoundary` around a `Resolve` caught an error on the
server. Pass `hydrate: { verifyMarkup: false }` for such a page.

The error names the first differing node by its DOM path below the root and
what differed:

```text
[Askr] Hydration mismatch detected at main > div:nth-child(2) > p: expected <span> but found <p>. ...
```

Pass `hydrate: { onMismatch(info) { ... } }` to receive `{ path, expected,
actual }` for each difference. In verify mode, returning `'continue'` patches
the markup and proceeds instead of failing; any other return value (the
default) fails with the error above. When the first comparison fails, nothing is
mounted and the server HTML stays. When the client-output check fails, the
app is already mounted and keeps working, navigation included, although
`hydrateSPA()` rejects; call `cleanupApp()` to remove it. With session auth the
root is emptied in both cases. Without verify mode (production) and for
`createIsland({ hydrate: { onMismatch } })`, hydration always patches and
proceeds. `onMismatch` is then a notification for each server node that did not
match what the client rendered (a different tag or text at the cursor) and for
each leftover server element or text it removed. A client node with no server
node left is not reported there.

### Common Causes

1. **Non-deterministic data**:

   ```tsx
   // NO Changes on each render
   <>
     <div>{Math.random()}</div>
     <div>{Date.now()}</div>
     <div>{Math.random() > 0.5 ? 'A' : 'B'}</div>
   </>
   ```

2. **Browser-only APIs**:

   ```tsx
   // NO window undefined on server
   <>
     <div>{window.innerWidth}</div>
     <div>{typeof window !== 'undefined' ? 'Browser' : 'Server'}</div>
   </>
   ```

3. **Conditional rendering based on environment**:
   ```tsx
   // NO Different output on server vs client
   {
     typeof window !== 'undefined' && <div>Client only</div>;
   }
   ```

### Solutions

1. **Use state for dynamic data**:

   ```tsx
   // OK Good - state initializes on mount
   function GoodComponent() {
     const [timestamp, setTimestamp] = state(Date.now());
     onMount(() => setTimestamp(Date.now()));
     return <div>{timestamp()}</div>;
   }
   ```

2. **Defer client-only content**:

   ```tsx
   // OK Good - waits for client
   function ClientOnly({ children }) {
     const [isMounted, setIsMounted] = state(false);
     onMount(() => setIsMounted(true));
     return isMounted() ? children : null;
   }
   ```

3. **Use refs for post-hydration updates**:

   ```tsx
   // OK Good - updates after hydration
   function ScreenWidth() {
     const [width, setWidth] = state(0);

     onMount(() => {
       setWidth(window.innerWidth);
     });

     return <div>Width: {width() || 'Calculating...'}</div>;
   }
   ```

## Event Handler Edge Cases

### Falsy Children

Askr correctly handles falsy children (`0`, `false`, `''`):

```tsx
function FalsyChildren() {
  const [count] = state(0);

  return (
    <div>
      <span>{count()}</span> {/* Renders "0" correctly */}
      <span>{false}</span> {/* Renders empty */}
      <span>{''}</span> {/* Renders empty */}
    </div>
  );
}
```

**Server output:**

```html
<div>
  <span>0</span>
  <span></span>
  <span></span>
</div>
```

### Event Handler Updates

Event handlers can update state immediately:

```tsx
function ImmediateUpdate() {
  const [value, setValue] = state('');

  return (
    <input
      value={value()}
      onInput={(e) => setValue((e.target as HTMLInputElement).value)}
    />
  );
}
```

State updates are batched and applied after the handler completes.

### Async Event Handlers

Async handlers work correctly:

```tsx
function AsyncHandler() {
  const [loading, setLoading] = state(false);

  const handleClick = async () => {
    setLoading(true);
    await fetch('/api/data');
    setLoading(false);
  };

  return (
    <button onClick={handleClick}>
      {loading() ? 'Loading...' : 'Fetch Data'}
    </button>
  );
}
```

## Performance Considerations

### SSR Payload Size

Event handlers don't increase SSR HTML size:

```tsx
// Component with many handlers
function ManyHandlers() {
  return (
    <div>
      <button onClick={() => console.log('1')}>Button 1</button>
      <button onClick={() => console.log('2')}>Button 2</button>
      <button onClick={() => console.log('3')}>Button 3</button>
      {/* ... 100 more buttons ... */}
    </div>
  );
}
```

**Server output:** No `onclick` attributes, minimal HTML size.

### Hydration Cost

Hydration cost grows with the number of listeners the server-rendered tree
adopts, and event delegation (the default) keeps per-listener work low. Askr
does not publish fixed timings: measure on your own devices and app. The
`tier2-subsystem-hydration-listeners.tsx` and
`tier2-subsystem-events-delegation.tsx` workloads (`npm run bench:tier2`) track
the runtime side of this cost in jsdom.

## Best Practices

### 1. Keep Handlers Simple

These fragments belong inside a component function; `state()` is render-scoped.

```tsx
// OK Good - simple handler
const [count, setCount] = state(0);
const simple = <button onClick={() => setCount(count() + 1)}>+</button>;

// NO Bad - complex logic in JSX
const inlineComplex = (
  <button
    onClick={() => {
      if (count() < 10) {
        setCount(count() + 1);
      } else {
        alert('Max reached');
      }
    }}
  >
    +
  </button>
);

// OK Better - extract to function
const handleClick = () => {
  if (count() < 10) {
    setCount(count() + 1);
  } else {
    alert('Max reached');
  }
};
const extracted = <button onClick={handleClick}>+</button>;
```

### 2. Use Event Delegation

Leave delegation enabled (default) for better performance:

```tsx
// OK Automatically delegated
<button onClick={handleClick}>Click</button>
```

### 3. Progressive Enhancement

Design for non-JS users:

```tsx
// OK Works without JS, enhanced with JS
<form action="/submit" method="POST" onSubmit={handleSubmit}>
  <button type="submit">Submit</button>
</form>
```

### 4. Avoid Inline Functions for Stable Handlers

```tsx
// NO New function on each render
{
  items.map((item) => (
    <button key={item.id} onClick={() => handleClick(item.id)}>
      {item.name}
    </button>
  ));
}

// OK Stable handler reference
const handleClick = (id: string) => console.log(id);
{
  items.map((item) => (
    <button key={item.id} onClick={() => handleClick(item.id)}>
      {item.name}
    </button>
  ));
}
```

### 5. Test Hydration

Always test SSR + hydration:

```tsx
// Server test
const html = renderToStringSync(() => <Component />);
expect(html).toContain('expected content');

// Hydration test
import { createIsland } from '@askrjs/askr/boot';
container.innerHTML = html;
await createIsland({ root: container, component: Component });
expect(container.querySelector('button')).toBeDefined();
```

## Troubleshooting

### Buttons Not Clickable After Hydration

1. **Check hydration completed**: Look for errors in console
2. **Verify event delegation enabled**: `isEventDelegationEnabled()`
3. **Test handler definition**: Ensure handler is defined in scope

### State Not Updating on Click

1. **Check handler fires**: Add `console.log` inside handler
2. **Verify state is read**: Ensure `count()` called in JSX
3. **Flush scheduler**: Call `flushScheduler()` if in tests

### Hydration Mismatch Errors

1. **Check for non-deterministic code**: Remove `Date.now()`, `Math.random()`
2. **Use `onMount` for client-only code**
3. **Verify server and client use same data**

## Summary

- OK Event handlers are NOT serialized to HTML (security, performance)
- OK Listeners attach during hydration (page becomes interactive)
- OK State values ARE rendered in HTML (preserved during hydration)
- OK Event delegation enabled by default (better performance)
- OK Progressive enhancement recommended (works without JS)
- OK Test both SSR and hydration (catch mismatches early)
