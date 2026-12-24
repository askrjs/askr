# Core: Rendering

Askr supports three output modes: DOM (SPA), server-rendered HTML (SSR), and pre-rendered
HTML files (SSG). The same component code works in all three modes.

## Presentation children

Import `RenderableChild` from `@askrjs/askr` when a component accepts a value
for a presentation slot. It accepts Askr elements, strings, numbers, booleans,
`null`, `undefined`, and recursively nested readonly arrays of those values.
Arrays flatten in order; booleans, `null`, and `undefined` render no content.
Text is escaped in server HTML. The type has no JavaScript export.

```tsx
import type { RenderableChild } from '@askrjs/askr';

type PanelProps = {
  heading?: RenderableChild;
  children?: RenderableChild;
};

function Panel({ heading, children }: PanelProps) {
  return (
    <section>
      <header>{heading}</header>
      {children}
    </section>
  );
}

const details = ['Ready', 2, [<strong>Review complete</strong>, null]] as const;
const page = <Panel heading="Release review">{details}</Panel>;
```

`RenderableChild` describes values, so a presentation slot using that type
does not accept a function, promise, arbitrary data object, or imperative DOM
node. Call an application-owned factory before passing its result to such a
slot. Other values tolerated by the renderer, such as bigint and generic
iterables, are outside this public value-child contract.

Factory and getter children have separate, explicit owners. A `Scope` provider
accepts either a value child or a zero-argument function returning value
children: `<ThemeScope value="dark">{() => <Panel>Ready</Panel>}</ThemeScope>`.
The provider renders that function in its owned scope. Native reactive JSX
children keep their existing [function-child semantics](#reactive-values-on-the-server).
This value type does not change those APIs or turn a presentation prop into a
factory prop. `Presence`, `layout()`'s child argument, and component props
typed `RenderableChild` share the same value contract; `layout()`'s return
type remains intentionally opaque.

## DOM rendering (SPA)

The default mode. Components are rendered into the DOM via
`createSPA({ root, registry })` or `createIsland({ root, component })`.

Keyed `For` updates publish through one renderer transaction. If evaluation or
a structural DOM insertion, standard element attribute write, input/textarea
value write, checkbox state write, or option selection write fails, Askr
restores the previously committed DOM and ownership
state; provisional listeners, refs, portals, resources, subscriptions, and
child owners do not become live. Cleanup belonging to a successful commit runs
only after the coherent DOM update. Cleanup failures are reported together and
do not roll back an already successful render.

### Teardown errors

When an update removes DOM, Askr tears down the removed subtree: callback refs
receive `null` (or, when the callback returned a function, that cleanup runs
instead and the callback is not called again), listeners and fine-grained bindings are removed, and component
lifetimes are disposed, running their cleanup functions (returned by mount
operations, tasks, and watches). Every one of these steps runs for every node in
the subtree, even when an earlier one throws. Each step runs at most once: a
callback ref that throws is not called with `null` again.

Failures are reported with the platform `reportError()`, the same path
[event handler errors](../advanced/event-delegation.md#handler-errors) take, in
development and production builds. Reports are queued and delivered in order
once the current task finishes (on the next microtask), after the DOM update is
complete. An `error` handler can therefore update state, and a handler that
throws cannot interrupt or roll back the update; Askr logs that failure with
`console.error` instead. The update is not rolled back, and the removed content
is not restored.

Reports are grouped by the unit that was cleaned up, a single failure as-is and
several as one `AggregateError`:

- Each removed DOM node produces one report for its refs, listeners, bindings,
  and the components hosted in it. Removing several nodes in one update (for
  example, clearing a list whose rows each fail) produces one report per node.
- A component tree disposed together produces one report: the failures of
  descendant components without `cleanupStrict` are handed to the component
  where disposal started, which reports them once.
- Failures from work that runs after an update commits (disposing replaced
  components, retiring the previous route, and mount or commit operations that
  throw) produce one report per update.

A disposed component aborts its signal with a context-free `AbortError` reason
shared across component lifetimes.

An `ErrorBoundary` does not catch teardown errors: they are not render errors,
and the nearest boundary is often part of the content being removed. Hosts
without `reportError()`, including Node and jsdom, rethrow the error from a
microtask, where Node and test runners treat it as an unhandled error. Stub
`globalThis.reportError` in tests that throw from cleanup on purpose.

`cleanupApp()` on an app created with `cleanupStrict: true` throws the failures
instead of reporting them (see [cleanup](./runtime.md#cleanup)).

### Fine-grained bindings and rollback

A function-valued prop or child (`title={() => ...}`, `{() => count()}`) is a
fine-grained binding. A binding always shows the current value of the state it
reads. A failed render never leaves it stale: the render's own output rolls
back to the last commit, while its bindings keep tracking state, including
changes made in the same flush as the failure.

When a failed commit proposed new props, `derive()` restores its last committed
computation and `selector()` restores its last committed source and comparator.
Their existing bindings keep tracking the committed dependencies, so rejected
prop values cannot leak into the DOM after rollback. A later successful render
can still replace those computations normally.

Replacing an element's ref clears the old ref before attaching the new one.
Both callbacks are attempted even when one throws; errors are reported after
the committed update, with multiple callback failures grouped in an
`AggregateError`.

```tsx
function Counter() {
  const count = state(1);
  if (count() === 2) throw new Error('boom');
  return (
    <p>
      <b>{() => count()}</b> <i>{count()}</i>
    </p>
  );
}
// After count.set(2): <b>2</b> <i>1</i>. The render rolled back; the binding
// reflects the state.
```

The rule covers structural function children too, such as a list whose
length follows state (`{() => Array.from({ length: n() }, ...)}`), inside an
element or in a component's fragment or array result. It also covers a child
component that re-renders on its own state: when that update joined a parent
render that failed, the child renders again after the rollback. A failed render
does not wait for the next state change to bring either of them up to date.
That catch-up render uses the child's last committed props with its current
state. If it throws, its error is reported alongside the original one (an
`AggregateError`, see [Update loop guard](./runtime.md#update-loop-guard)).

After `hydrateSPA`, structural function children in a component's fragment or
array result keep updating for both keyed and unkeyed items, including after a
failed render rolls back.

Read the state in the render instead of a binding when a value must change
together with the rest of the component's output.

### Transparent component ranges

A component may return a Fragment or an array when it needs multiple sibling
nodes without an application-visible wrapper:

```tsx
function PageHeader() {
  return (
    <>
      <h1>Dashboard</h1>
      <nav>...</nav>
    </>
  );
}
```

Fragments and arrays remain structurally transparent in SPA rendering, SSR,
SSG, and hydration. Their nodes are direct siblings at the component call
site. This includes context scopes that return their marked children together
with an automatic portal host. Askr uses internal comment-anchored ranges to
retain update and cleanup ownership; it does not insert a `div` or another
visible host element.

When a component returns a fragment or array containing child components,
updating the parent with new props keeps each child's state and DOM node as
long as its type and key still match. The same ownership applies to children
inside nested fragments and to server nodes adopted during hydration. Change a
child's key when it should start with fresh state.

During hydration, a keyed `For` adopts only its own server-rendered rows even
when a static or component child precedes it in the same parent. The unrelated
sibling and every adopted row keep their DOM identity through later reorder
and removal commits.
Rows returned by components as text or fragments also retain their server nodes
when text sits before or after the list, with markup verification enabled.

In a mixed parent, an empty or newly emptied `For` also preserves the first
following sibling as its reconciliation cursor. Later static nodes, components,
and control boundaries are updated in place instead of being duplicated,
reordered, or remounted. This applies equally to accessor-backed collections
and parents that contain portal writers.

Rows of a nested `For` also commit their own reactive updates when the list
shares an element with text or other children, such as
`<li>Label: <For each={items}>...</For></li>`. The surrounding children keep
their DOM identity while rows update, reorder, or leave. A failed parent
update retains the previous row commit boundary.

When a row callback reads a getter directly and that getter changes with the
list in one flush, the list reconcile absorbs the row's scheduled update.
Removed rows do not run again, and retained rows render once with the latest
item, index, and getter value.

Re-showing a `Show` branch that contains a `For` renders the current row items,
positions, and callback values, including when the list and branch change in
the same flush.

When a keyed row renders a transparent component range, the row continues to
follow the component's current owned range after reactive resource, portal, or
result updates. Parent reconciliation preserves that live range and its editor
or widget identity instead of restoring a stale pre-update range. Cleanup
ownership remains balanced when the row is later replaced or removed.

### Development warnings

In development builds (never in production) the renderers log each of these
once, so a typo or a markup mistake does not stay silent:

- **Invalid nesting** the HTML parser would rewrite: a block element such as
  `<div>` or `<section>` inside a `<p>`, an `<a>` inside an `<a>`, a `<button>`
  inside a `<button>`, a `<form>` inside a `<form>`, and, when rendering on the
  server, a `<tr>` directly inside a `<table>` (the browser inserts a `<tbody>`,
  so the server markup would not match the client tree). One warning per
  parent/child pair.
- **A DOM node or a Promise passed as a child.** Neither renders. Attach the node
  from a ref and read the Promise's value with `resource()`. One warning per
  value.
- **Partly keyed lists.** A dynamic list whose children are some keyed and some
  not warns once per component, next to the existing missing-keys warning.
- **Unknown event props.** An `on*` handler on a built-in element that matches
  no DOM event (`onClck`) never runs; the warning suggests the closest event
  prop. Custom elements (tags with a hyphen) can fire any event and are not
  checked.

### Tree depth

The client renderer and SSR render nested elements and components
recursively, so tree depth is bounded by the JavaScript call stack. Askr
supports at least 200 levels of nested elements and components on the default
Node.js stack; the exact ceiling depends on the engine and its stack size. A
component that returns the same component type directly, with no hooks and no
element in between, is walked iteratively and does not count against that
limit.

When Askr recognizes a stack overflow during a render, it throws a
`RenderDepthError` (exported from `@askrjs/askr`) whose `cause` is the engine's
error. It usually means the tree is too deep, but a component or computation
that recurses without end produces the same error. If stack exhaustion raises
an unrecognized engine error, or leaves too little stack to build the wrapper,
that engine error can surface directly. `RenderDepthError` reaches the nearest
`ErrorBoundary` like any render error; without one, the render throws and the
committed DOM is left unchanged. Render long sequences as lists, for example
with `For`, instead of nesting them.

During deferred selective hydration, an unhandled depth error is reported as
an uncaught error. The boundary stays dormant so a later reveal can retry it.

### Templates

The children of a `<template>` are rendered into its `content`, where the HTML
parser puts them, by a client render, an update and hydration alike. A
`<template>` in SVG or MathML has no `content` and is an ordinary element.

The content is inert, as in parsed markup: images and media do not load, custom
elements do not upgrade, and delegated event handlers do not hear events there.
To use the content, copy it with `document.importNode(template.content, true)`,
which copies the nodes but none of their handlers or refs. Handlers and refs
stay with nodes that you move into the page instead. As with any element, askr
still expects such nodes where it rendered them, so a later change to a list
that they belong to can throw.

A client render does not attach declarative shadow roots: a
`<template shadowrootmode>` that it creates stays a template, with its children
in `content`. Only the HTML parser turns one in server markup into a shadow
root, which hydration does not take over.

### Imperative widget hosts

Use `imperativeChildren` when a third-party widget owns all descendants of an
intrinsic host. Askr will keep updating the host's attributes, event handlers,
and ref, but it will not reconcile or detach the widget-owned DOM after mount.
JSX children, if supplied, are rendered on the first mount only.

```tsx
function EmbeddedWidget() {
  return <div ref={mountWidget} imperativeChildren />;
}
```

The marker is renderer-only and is not emitted as an HTML attribute. Leave it
off for normal declarative elements so removing JSX children continues to clear
their DOM and lifecycle ownership normally. A managed host with no declared
children also clears descendants inserted by other code on its next update.

### Attributes written by other code

Askr only removes what it rendered. On re-render, props are diffed against the
props Askr last applied to that element, not against the live DOM, so
attributes, class tokens and inline style properties added by other code
survive: a focus trap setting `aria-hidden` or `inert`, an animation library
setting `style.transform`, a tooltip adding `data-*`, or `classList.add(...)`.

- A prop that disappears (or becomes `null`/`undefined`/`false`) removes only
  what Askr wrote for it: the attribute, its own class tokens, or its own style
  properties.
- A `value` or `checked` prop of an `<input>` or `<textarea>` that was never
  written stays unwritten: while it is `null` or `undefined`, renders leave what
  the user typed or checked. The same holds for `value={false}`. Removing a
  `value` Askr did write clears the control's value and drops the attribute, so
  a checkbox or radio submits `on` again and a submit or reset input shows its
  default label. A `<select>` follows the next rule, and `selected` on
  `<option>` follows neither.
- A `<select>` whose `value` is `null`, `undefined` or `false` has nothing
  selected, apart from an option with an empty value, until the user chooses.
  Renders then keep the choice, also when options change, while the chosen
  option, or another with the same value, exists. A form reset, a written value,
  the removal of the chosen option or a script that changes the selection
  forgets it.
  - The choice is what the user did: `input` and `change` events, or a selection
    changed before hydration. After hydration a script's selection is not one,
    and the next render clears it.
  - A choice made before hydration is found by comparing the selection with a
    fresh parse of the select's markup. A script that changes the select before
    hydration (adds, removes or sorts options, disables one, or sets `size`,
    `multiple` or `selectedIndex`), or a default Trusted Types policy that
    rewrites the markup, can leave a selection that counts as the user's choice.
  - It is not kept for a select with a `<button>` child, or where a Trusted
    Types policy refuses the markup.
  - A `multiple` select with an option whose value is empty has that option
    selected again after the user deselects everything.
  - The events are watched on the document or shadow root that holds the select
    when it renders. After a mount point moves to another one, choices and form
    resets can be missed.
- A prop whose value did not change since the last render costs no DOM read or
  write, so a value other code overwrote (a changed `title`, a removed class
  token) stays as that code left it until the prop's value changes. When it
  changes, Askr writes the new value. Form control state (`value`, `checked`,
  `selected`) is the exception: it is compared with the live control on every
  render. For `style` objects the entries are compared one by one, so a new
  object with the same entries is unchanged.
- Hydration keeps the server attributes the client never renders (a
  `data-theme` set before the app loads, a browser extension's marker). It
  removes only Askr's own bookkeeping (`data-skip-hydrate`, `data-key`,
  `data-askr-key-kind`) and an attribute whose prop the client renders as
  `null`, `undefined` or `false`. With `hydrate.verifyMarkup` (the default in
  development) it removes every attribute the client does not render, so a
  mismatch shows up.

### Class values

`class` and `className` take a string, or a list or object of class names that
renders as a string on the client and on the server:

```tsx
<li class={['item', { active: selected(), disabled: off }, extra]} />
```

Strings, numbers and nested lists contribute their names; falsy items are
skipped; an object contributes the keys whose values are truthy. A collection
that names nothing renders no `class` attribute. A changing collection updates
only the tokens Askr owns, like a changing string.

### Attributes and DOM properties

Intrinsic props render as attributes, so SSR can serialize them and hydration
can compare them. Form state is also synced to the live property: `value`,
`checked` and `selected`. A few more props are written as DOM properties
because their attribute does not control the live state:

| Prop            | Element             | Written as                                    | SSR             |
| --------------- | ------------------- | --------------------------------------------- | --------------- |
| `muted`         | `<video>`/`<audio>` | `el.muted` and the `muted` attribute          | renders `muted` |
| `indeterminate` | `<input>`           | `el.indeterminate` only                       | not rendered    |
| object/array    | custom elements     | `el[name]`                                    | not rendered    |
| non-string      | custom elements     | `el[name]` when `name in el` (else attribute) | renders attr    |
| `prop:name`     | any                 | `el.name`, assigned as-is (including `false`) | not rendered    |
| `attr:name`     | any                 | the `name` attribute, never a property        | renders `name`  |

```tsx
function Media(props: { muted: boolean; stream: MediaStream; rows: Row[] }) {
  return (
    <>
      <video muted={props.muted} prop:srcObject={props.stream} />
      <input type="checkbox" indeterminate={() => someChecked()} />
      <data-grid rows={props.rows} attr:theme="dark" />
    </>
  );
}
```

On a custom element, a boolean, number or function value is assigned to the
property when the element has one by that name at write time (`name in el`, so
an upgraded element gets a typed value) and is written as an attribute
otherwise, for example before the element is defined. Strings always stay
attributes. So do the global attributes every element has a property for, such
as `draggable`, `spellcheck`, `translate`, `popover`, `hidden` and `title`,
unless the element's class defines the property itself: the server writes the
attribute, and the built-in property would write something else. `prop:` and
`attr:` are explicit overrides, and a function given
`prop:` on a custom element is assigned as-is (a formatter, a callback), not
called as a reactive binding. On a built-in element `prop:name={() => ...}`
remains a binding.

Form state props accept a function or cell like any other prop, and the
binding keeps the live property in sync: `value={() => name()}` on an
`<input>` or `<textarea>`, `checked={() => on()}`, `selected={() => on()}`
on an `<option>`, and `value={() => role()}` on a `<select>` (an array for
`multiple`). A `<select>` value is applied again after the select's own
children are created or updated, so options written directly inside it can
come from the same render. Options rendered by a `For` or a function child
are not tracked: the value is not re-applied when only they change, so keep a
value's option rendered before selecting it.

During SSR, a `<textarea value>` writes its value as the element's text
content, which is where the parser reads a textarea's initial value, so the
control is filled before hydration. Hydration keeps that server text in place.
`<pre>`, `<textarea>` and `<listing>` content that starts with a newline is
written with one extra newline, because the parser drops the first one; the
parsed text matches what the component rendered.

During SSR, a controlled `<select value>` marks matching `<option>` elements
with `selected`, including options inside `<optgroup>`. A single select marks
the first match; `multiple` with an array marks every match. If nothing matches,
no option is marked. Client rendering keeps those option attributes and live
selection in sync so hydration can adopt the server nodes.

```tsx
function RolePicker() {
  const role = state('admin');
  return (
    <select
      value={() => role()}
      onChange={(event: Event) =>
        role.set((event.currentTarget as HTMLSelectElement).value)
      }
    >
      <option value="viewer">Viewer</option>
      <option value="admin">Admin</option>
    </select>
  );
}
```

Values SSR cannot render are applied when the client hydrates. Attributes a
property reflects (`prop:href` sets `href`, `prop:hidden` sets `hidden`) are
kept on re-render like any other attribute Askr rendered.

A `type="number"` input is compared by number: while the user types `1.0` or
`1.5e2` the text is not rewritten when it equals the rendered value
numerically, so the caret and the typed text survive a re-render.

A form reset returns a controlled `<input>`, `<textarea>` or `<select>` to the
current `value` prop, not to the value it was mounted with.

Removing `value` from an `<input>`, `<textarea>` or `<select>` resets the
control to `''`. A checkbox or radio goes back to its default value, `on`, and a
submit or reset input to its default label. On any other element (`<option>`, `<button>`, `<li>`,
`<progress>`) `value` is a plain attribute, so removing the prop removes the
attribute, the same as mounting without it.

When one of these props is removed, Askr puts the property back to its
default: `muted` and `indeterminate` become `false`; a property that reflects
to an attribute has that attribute removed; an own property (an expando, or a
value set before a custom element upgraded) is deleted; other string
properties become `''` and booleans `false`. Numeric properties with no
attribute (`prop:volume`) keep their last value. A failed commit rolls
property writes back with the rest of the element.

URL attributes are checked the same way on the client and in SSR. `href`,
`action`, `formAction` and `xlink:href` render only relative URLs or the
`http`, `https`, `mailto`, `sms`, `tel` and `blob` schemes (a `blob:` URL
names an object the page created itself, such as a generated download). `src`
and `data` render any URL except a script scheme (`javascript:`, `vbscript:`). The scheme is
read case-insensitively after trimming the value and removing ASCII spaces
and control characters (U+0000-U+0020, U+007F-U+009F) anywhere in it, so
`java\tscript:` is still a script URL. A non-string value is converted to
text once, and that text is both checked and written.

A blocked value, such as a custom `vscode:` or `slack:` link in `href`, is
omitted. In development Askr logs a warning naming the attribute and the
blocked scheme, once per attribute and value; production omits it silently.
To link to a trusted custom scheme, leave the `href` prop off and set the
attribute from a ref. Askr does not remove attributes it did not render:

```tsx
<a ref={(el) => el?.setAttribute('href', 'vscode://file/src/app.ts')}>
  Open in VS Code
</a>
```

The escape hatches keep the usual guards:

- URL properties (`href`, `src`, `action`, `formAction`, `data`) are checked
  after converting the value to a string, so a `URL` object or any value with
  a `javascript:` `toString()` is dropped. Built-in elements receive the
  checked string, so a `toString()` cannot change its answer after the
  check. A blocked value also clears the property it replaces.
- `attr:` URL attributes keep the attribute URL guard, `attr:on*` never
  renders an inline handler, and `attr:` values must be text: objects
  (including `attr:style={{...}}`) are not rendered on either side.
- `prop:innerHTML`, `prop:outerHTML` and `prop:srcdoc` are ignored (use
  `dangerouslySetInnerHTML`), as are `prop:__proto__`, `prop:constructor` and
  `prop:prototype`. The `srcdoc` attribute (and `attr:srcdoc`) is ignored for
  the same reason on both sides: it is parsed as HTML. Development logs a
  warning once; production omits it silently.

No prop writes an inline handler. A name starting with lower-case `on` and
longer than two letters is an event prop (`onClick`), so a string value does
nothing. Any other name starting with `on` in some case (`on`, `OnClick`,
`ONLOAD`) is ignored on both sides, on custom elements too. Use a `data-` name
for data, such as `data-on`.

Custom element properties are assigned even if the element is not defined
yet, as Lit's `.prop` bindings do. Until the element upgrades, the value is an
own property that shadows the class's accessor, so an element that may be
defined after it renders should re-read such properties in its constructor
(the "lazy properties" pattern), or be defined before Askr renders it.

A function value is still a reactive binding, so pass a callback property as
`prop:onSelect={() => handler}`. The binding's result is assigned as-is, even
a cell: `prop:source={() => cell}` passes the cell, not its value.

See [Runtime](./runtime.md) for boot APIs.

## Server-Side Rendering (SSR)

Askr renders components to an HTML string on the server. The client hydrates the result.

### Current status

The component render phase is synchronous. Critical route-loader data is
awaited before rendering. Explicit `defer()` values render a `Resolve` fallback
immediately and make the route-request result streamable; async components,
async `resource()` loaders, and async document renderers still throw so output
remains deterministic.

### Streamed `Resolve` boundaries

Rows written directly in a `<table>` that holds a boundary have no `tbody`
until the last patch of the response, or until the client hydrates, so styles
such as `tbody tr` apply to them late. Write the `tbody` yourself to have them
apply from the start.

Moving such rows blurs a focused field in them, so the response puts its focus
and selection back; `blur` and `focus` listeners run. Hydration moves rows
written directly in a `<table>` too, on a settled page as well: it keeps each
server row and puts it where a client render does, so selectors such as
`tbody tr` stop applying. Typed text, focus and selection stay, though a browser
without `moveBefore` may run `blur` and `focus` listeners. Custom elements in
moved rows run `disconnectedCallback` and `connectedCallback`, also where the
rows move with `moveBefore`. A `tbody` you write
avoids all of this.

In a `<table>`, give one kind of child from each value: rows, sections
(`thead`, `tbody`, `tfoot`) or columns (`col`, `colgroup`). The content is
parsed in a `<template>`, which drops a section that follows a row, or a row
that follows a column. It also drops a `colgroup` that follows a bare `col`:
write every `col` of one value in a `colgroup`, or none.

The response moves as little as it can, but some content still has to move:
rows written directly in a `<table>`, and a section after static rows that has
more rows or a pending boundary after it. A moved frame reloads and a moved custom element
reconnects. Write the `tbody` yourself around such content.

A patch costs about the same however many came before it. Firefox can still
take much longer than Chromium to load a very large streamed page. It takes
about as long when the patch scripts do nothing, so the time goes into reading
the response; send fewer, larger boundaries if it matters.

The first chunk of a streamed response holds each pending `Resolve` as its
`pending` content between two comments. When a value settles, the response sends
its content in a `<template>` with a small script that moves it into that place,
so a boundary can sit in any parent, including `table`, `tbody`, `tr`,
`colgroup`, `select`, `svg` and `math`. Under a content security policy, pass
`cspNonce` so those scripts run; `hydrateSPA` applies any that did not.

The comments carry a random token made for each response, so comments in other
markup, such as `dangerouslySetInnerHTML`, are never taken for a boundary. A
streamed response with pending boundaries therefore differs on every request,
`renderRouteRequestToString()` included; do not derive an `ETag` from its body.
A test that compares that markup can fix the token by stubbing
`crypto.getRandomValues`. The token needs Web Crypto: without it, a response with
a pending boundary fails with an error saying so. Renders that never stream, such as `renderToString()`
and static generation, write no comments.

The `pending` content is ordinary markup, so it must be valid where it is
written: use a row in a `tbody`, a cell in a `tr` and an option in a `select`.
The browser moves a bare string such as `pending="Loading"` out of a table,
where no patch can remove it. Do not put a `Resolve` inside `textarea`, `title`
or another element that holds only text: no patch can reach it there, so the
server writes only its `pending` content. A `Resolve` inside a `<template>`
receives its content like any other, except in a `<template shadowrootmode>`:
the browser makes it a shadow root, which no patch reaches, so it keeps its
`pending` content.

If `children` throws for a settled value after the shell was sent, the server
logs the error and renders that boundary's `rejected` state, then finishes the
response. `rejected` receives `Deferred value rejected.` unless the error has
`expose: true`. If `rejected` throws too, the boundary keeps its `pending`
content. The browser still receives the value and renders `children` itself.
Its markup then differs from the server's, so `hydrateSPA` does not verify the
markup of such a page.

No element wraps a pending boundary. To style the loading state, style the
`pending` content. Without JavaScript the page keeps showing that content.

### URL-based rendering

Use the URL-based helper when the server needs to resolve routes explicitly:

```tsx
import { renderToString } from '@askrjs/askr/ssr';
import { createRouteRegistry, route } from '@askrjs/askr/router';

const registry = createRouteRegistry(() => {
  route('/users/{id}', ({ id }) => <div>User {id}</div>);
});

const html = renderToString({ url: '/users/42?q=active', registry });
```

The URL is parsed and matched against registry routes. The matched component renders
to an HTML string. This synchronous helper does not run route loaders, and it
throws `SSRAccessDecisionError` for auth or policy redirects and denials instead
of rendering them; use `renderRouteRequest()` for routes with loaders or when
the server needs the redirect or deny result (see the [SSR Guide](../guides/ssr.md)).

To keep route handlers app-only, pass a `document` callback that wraps the
rendered app HTML into a full document:

```tsx
import {
  escapeHtml,
  renderToString,
  type DocumentRenderer,
} from '@askrjs/askr/ssr';
import { registry } from './routes';

const document: DocumentRenderer = ({ appHtml, context }) => `<!doctype html>
<html lang="en">
  <head>
    <title>${escapeHtml(context.pathname)}</title>
  </head>
  <body>
    ${appHtml}
  </body>
</html>`;

const html = renderToString({
  url: '/users/42?q=active',
  registry,
  document,
});
```

The lower-level `renderToStream()` document callback buffers app HTML before
wrapping it. Full-stack applications instead return the route-request Web
stream to `@askrjs/vite/server`, which composes template prefix, app chunks,
and suffix without buffering the complete response.

### Reactive values on the server

Function children and props, and `state` or `derive` cells passed as children
or props, are reactive on the client. The server
calls each one once, without subscribing to what it reads, and renders the
current value exactly as a static child or prop with that value: text is
escaped, elements and arrays render as markup, and `null`, `undefined`, and
`false` render nothing. Hydration therefore finds the same text and attributes
and adopts the nodes in place, then keeps them reactive. Event handlers
(`on*`) and `ref` are never called.

```tsx
function Greeting() {
  const name = state('Ada');
  return <p title={() => `Hello ${name()}`}>{name}</p>;
}
// SSR: <p title="Hello Ada">Ada</p>
```

A function child may return a cell, which is read in turn, so
`{() => (useFull() ? fullName : shortName)}` renders, and on the client
follows, whichever cell is selected. Only that one level is read: any other
function in a function child's result (returned directly, or inside an array
or fragment it returns) renders nothing, and so does a component that returns
a function or a cell. Elements a function child returns keep their own
reactive children and props.

A function prop follows the same rule: `title={() => (useFull() ? fullName :
shortName)}` renders the selected cell's value on the server and the client,
and the client binding follows both the choice and the chosen cell.
`prop:` is the exception: it assigns the function's result as-is, so
`prop:source={() => cell}` hands the cell itself to a custom element.

Function children are not limited to elements. A function or cell among the
items of a fragment or array a component returns, such as a layout that
renders `<>{props.children}</>`, a function child of `ErrorBoundary`, and a
function child of `Portal` render and update the same way. Both renderers
follow these rules, so server markup and client output agree.

A function child may use what a component body uses: hooks such as
`state()`, `resource()`, `task()` and `watch()`; `Show`, `For` and `Case`;
and `readScope()`, which sees the providers around the position the function
was written in (including a provider rendered by a wrapper component around
it). The server renders every function child as a small component
(`FunctionChild`). The client does the same among fragment, array,
`ErrorBoundary` and `Portal` children. Inside an element, a function child
that only reads values is bound straight to the DOM with no component; the
first time a run asks for a component (a hook, `Show`/`For`/`Case`, a
resource), that run is abandoned and the element's function children become
`FunctionChild` components from then on. That first read runs again as the
component, so code before the first hook can run twice: once on mount (or on
the run that first reaches a hook) and again after the upgrade. Keep side
effects out of that part of the function.

Either way, hooks run in the function's call order, keep their state across
re-runs and run lifecycle work. When a run calls a different sequence of
hooks than the last one, for example `{() => (open() ? <Show .../> : 'none')}`
or a `state()` called only in one branch, the function child remounts: its
previous hooks are disposed (their cleanups run before the new run's
`task()` work) and it starts again with
fresh state, instead of reporting a hook-order error as a component body
does. A remount also recreates the DOM the function child rendered, so an
element inside it that had focus loses it; keep inputs outside a function
child whose hooks change, or give it the same hooks on every run.

```tsx
<Theme value="dark">
  <p>{() => readScope(Theme)}</p>
  <div>
    {() => (
      <Show when={open} fallback={<em>closed</em>}>
        <For each={items} by={(item) => item.id}>
          {(item) => <Row item={item} />}
        </For>
      </Show>
    )}
  </div>
</Theme>
```

A function child or prop that throws is a render error on both sides: the
nearest `ErrorBoundary` renders its fallback, and without one the render (or
the client update) throws.
Without an explicit fallback, the boundary shows a visible alert with the
error message and a retry button.

### Text inside `<script>` and `<style>`

The HTML parser does not decode entities inside HTML `<script>` and `<style>`
elements, so SSR writes their text children verbatim instead of
entity-escaping them. CSS such as `ul > li` and scripts such as
`a < b && c > d` reach the browser unchanged and match the text the client
renderer creates, so hydration adopts the element in place.

Only characters that could let markup form are rewritten, case-insensitively,
over the concatenated text of all children, so a sequence split across children
is caught:

- In `<style>`, every `<` is written as the CSS escape `\3c ` (the space ends
  the escape). No markup can form, whatever context the parser reads the text
  in. Inside CSS strings, `url()`, and comments the escape denotes `<`.
- In `<script>`, every `</` becomes `<\/`, so no closing tag of the script or
  of any ancestor can form, and the `<` of `<script` and `<!--` is written as
  `\u003C`. Inside JavaScript string, template, and regular-expression
  literals, and inside JSON strings (`type="application/json"`, `importmap`,
  `application/ld+json`), these rewrites denote the original characters, so
  the content stays valid.

Some text has no safe raw form, so it does not survive unchanged:

- In scripts, `</`, `<!--`, and `<script` outside a string, template, or
  regular-expression literal may change meaning or become a syntax error.
  Keep them inside literals, where the rewrites are exact.
- In styles, a `<` outside strings, `url()`, and comments reads back as an
  escaped identifier instead of `<`. This affects custom property values that
  contain `<` and range media queries such as `@media (width < 600px)`; write
  those as `(max-width: 599.98px)` or `(600px > width)` instead.

The same holds for the other elements the parser reads as raw text: the text
children of `<xmp>`, `<iframe>`, `<noembed>` and `<noframes>` are written
verbatim, and only the sequence `</` is written as `<\/` so the element's end
tag cannot form, including across adjacent text children. An element nested
inside one of them keeps its text entity-escaped.

Raw text is written only for an HTML `<script>` or `<style>` whose ancestors
are all ordinary HTML content. Otherwise SSR keeps the text entity-escaped:

- Inside `<svg>` and `<math>` (foreign content), `<script>` and `<style>` are
  ordinary elements whose text the parser reads as markup. HTML integration
  points such as SVG `<foreignObject>`, `<desc>`, and `<title>`, MathML
  `<annotation-xml>` with an HTML `encoding`, and MathML text elements (`<mi>`,
  `<mo>`, `<mn>`, `<ms>`, `<mtext>`) return their children to HTML.
- Inside `<select>`, including its `<option>` and `<optgroup>` children, the
  parser ignores a `<style>` start tag and reads its text as markup, so
  `<style>` text stays escaped. `<script>` is still parsed as a script there,
  and `<template>` content returns to ordinary HTML.
- Inside an element whose content the parser reads as text (`<noscript>`,
  `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, `<textarea>`, `<title>`,
  `<plaintext>`), a nested `<script>` or `<style>` is not an element at all,
  and raw content could close the ancestor.

Portal content follows the context of the host it renders at.

Children of `<script>` and `<style>` may be strings, numbers, fragments,
components that return text, `Show`/`For`/`Case` boundaries, and error
boundaries, and function or readable children, which contribute their
current value. Element children throw during SSR, because they have no raw
text form. `dangerouslySetInnerHTML` is still written as given and is not
rewritten.

On the client, a `dangerouslySetInnerHTML` value with a `__html` field owns
the element's content instead of its JSX children. When that value is
removed, JSX children mount again. An absent or malformed value leaves the
children managed normally. A re-render with the same `__html` string neither
reads nor writes the element, whether or not the payload object is new, and in
development the usage warning appears once per element.

### Client hydration

```ts
import { hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';

const registry = createRouteRegistry(() => {
  route('/', () => <Home />);
});

await hydrateSPA({ root: 'app', registry });
```

When a server-rendered subtree is entirely intrinsic and its tags, attributes,
form state, text, and child shape already match, hydration adopts those nodes
in place and publishes only refs and event bindings. The adoption is scoped to
the hydration mount or a deferred-boundary activation and remains
transactional. Range markers, matching elements, empty placeholders,
transparent component ranges, and SSR portal hosts are eligible for adoption
only inside that scope. Keyed trees, reactive props, and any mismatch use the
normal reconciliation path.

For an adopted host with `dangerouslySetInnerHTML`, matching parsed HTML keeps
the server's descendant nodes in place. Different content is applied through
the normal transactional raw HTML write.

A page root that returns several sibling nodes, including leading text, adopts
each matching server node in place. The automatic default portal host does not
consume one of those siblings when it has no server-rendered content.

Ordinary client reconciliation never infers ownership from matching-looking
DOM. Unmatched nodes and ranges are removed from a captured next sibling,
their component subtrees are torn down exactly once, and newly rendered
content receives fresh ownership. This distinction prevents stale server-like
or consumer-inserted DOM from surviving a control-boundary update while
preserving node identity, focus, selection, context, and portal anchors during
real hydration.

When `hydrate.deferBelowFold` is enabled, each deferred marker owns a local
hydration record. Revealing one boundary activates only that boundary inside a
single lifecycle transaction; it does not rerun the application root. Refs,
listeners, reactive bindings, and ownership are published at commit. A failed
activation restores the marker and remains retryable, while root cleanup drops
unrevealed records. Permanent `skipSelectors` remain skipped.

### Stacking layers

A portal renders each mounted writer as an independent layer in source order.
Updating or removing one writer leaves the other
writers' content and DOM in place. Each writer's content remains owned by that
writer, so its tasks, watches, and resources end when it unmounts. To manage a
collection of layers from one component, a single writer can still own the
list and render it with keyed children:

```tsx run=layer-stack
import { defineScope, readScope, state } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import { definePortal } from '@askrjs/askr/foundations';

interface Layer {
  id: string;
  title: string;
}

interface LayerStackApi {
  open(layer: Layer): void;
  close(id: string): void;
}

const LayerStackScope = defineScope<LayerStackApi | null>(null);

/** Render once where layers should appear, for example at the end of the app. */
export const LayerHost = definePortal();

export function LayerStack(props: { children?: unknown }) {
  const layers = state<Layer[]>([]);
  const stack: LayerStackApi = {
    open(layer) {
      if (layers().some((open) => open.id === layer.id)) return;
      layers.set([...layers(), layer]);
    },
    close(id) {
      layers.set(layers().filter((layer) => layer.id !== id));
    },
  };
  return (
    <LayerStackScope value={stack}>
      {props.children}
      <LayerHost.render>
        <For each={layers} by={(layer) => layer.id}>
          {(layer) => (
            <div role="dialog" data-layer={layer.id}>
              {layer.title}
            </div>
          )}
        </For>
      </LayerHost.render>
    </LayerStackScope>
  );
}

export function useLayerStack(): LayerStackApi {
  return readScope(LayerStackScope)!;
}
```

Layers render at `<LayerHost />` in the order they were opened. `LayerHost`
is one channel for the whole module, so render one `LayerStack` and one
`<LayerHost />` per module instance. Applications that mount several roots
should create `LayerHost`, `LayerStack`, and the scope inside a factory called
once per root. Opening an id
that is already open does nothing, and closing one layer keeps the others' DOM
nodes because `For` tracks each layer by its key.

### Portals on the server

`Portal`, `DefaultPortal`, and portals created by `definePortal()` render in
SSR and SSG output. Host and writer evaluation order does not affect the
result: Askr collects portal writes for the current render root, then places
the final value at its host position.

```tsx
import { DefaultPortal, Portal } from '@askrjs/askr/foundations';

const Page = () => (
  <main>
    <DefaultPortal />
    <Portal>
      <div class="overlay">Open overlay</div>
    </Portal>
  </main>
);
```

An explicit `DefaultPortal` is preferred over the automatic host appended by
the SSR and SSG runtimes. Without an explicit host, the automatic host renders
the content after the application root. Multiple writers to the same portal
render as ordered layers on both the server and client.

Portal values are scoped to one server render root. A portal created with
`definePortal()` can be reused by application code without carrying content
between routes or requests.

Portal content may itself write to a portal, the same one or another. The server
renders it where the browser does: writers are ordered by where they stand, and
one inside portal content stands at the host that shows that content. Its
failures reach the boundaries around it in that content, then its writer's.

A response that streams is the exception, since its hosts are filled in parts.
When it has portal content that writes to a portal, each host is filled once:
what content writes to a host already filled is not in the server's HTML, and
hydration adds it. The server's HTML still passes `verifyMarkup`. Content added
while the page hydrates is a difference between the server's and the client's
markup, though: hydration reports it, and `hydrateSPA` may reject after the
application has mounted.

Where the server did render such content in a page that does not stream, it
ends the markup with `<!--askr-nested-portals-->`, which tells hydration to look
for it. Keep the comment in the hydration root.

A server render throws when content writes content without end: past 1000 levels
or 100000 such writes in all. No `ErrorBoundary` takes this failure. The browser
has its own limit, on a portal host that has to update more than 50 times in one
update.

Hydration adopts the server-rendered portal
content and attaches its normal bindings. Named portal hosts retain matching
server nodes with or without a key, whether the writer renders before or after
the host.

On the client, removing a portal writer clears its host content and disposes
the content components, including their tasks, watches, and resources. Removing
the host disposes those components as well. A writer that leaves does not
clear the other writers' layers.
An error while rendering portal content reaches the writer's nearest
`ErrorBoundary`, or a boundary around the host when the writer has none, on the
first render and on updates. Content that failed is rendered again when a writer
of that portal next writes. If a host failed to mount, the update that was
placing it runs again then; content that still fails is reported once more.
While an explicit `DefaultPortal` host is mounted, the automatic host renders
nothing. When the explicit host unmounts, content returns to the automatic
host, except while an `ErrorBoundary` fallback has replaced the explicit host:
the content stays off the automatic host until that boundary recovers.
An imperative `DefaultPortal.render()` call outside a component writes to the
single connected app root, if there is one. A write made before the first root
mounts appears when that root mounts. With multiple connected roots, the write
is ambiguous and appears in none of them.

SSR and SSG retain internal comment anchors at default-portal writer positions
and around the content of every portal host, including an explicit host with no
content. Hydration renders each host after the rest of the tree and adopts the
server's elements inside its range, wherever the host stands, so typed text,
focus and selection stay as they do outside portals. Portal content therefore
mounts after the components around its host. A node in that range that does not
match the client is replaced and reported like any other mismatch. The anchors
keep adjacent application nodes in position without a visible wrapper element.
Unused or explicitly suppressed automatic hosts are omitted.

An `ErrorBoundary` around a host takes a failure in its content during
hydration too. It shows its fallback right after the hydration commit.

Ranges that stand next to each other are matched as a group, so an empty host
that only the server or only the client renders does not move the others.

While a streamed boundary is pending, the server marks where each writer's
content starts, so each writer adopts its own part. Default-portal content that
a boundary wrote after the host rendered is streamed where the writer stands,
and each `<Portal>` adopts its own, wherever that is in the root.

In portal content, the server's `<input>`, `<textarea>`, `<select>` or
`contenteditable` element is kept only for one that renders the same `id`,
`name` and `type`, and for a checkbox or radio button the same `value`, as the
parser reads them from the server's markup. Otherwise it is built anew, with a
mismatch report that shows those attributes where one is made at all, and what
was typed or chosen in it is lost. Give every such field an `id` or a `name`
that the server and the browser agree on: it then never takes what was typed
into a field named differently. An attribute given as a function or an object is
not compared. Other elements, such as a `<form>` around the fields or a custom
element with a value of its own, are matched by their place and tag, as
everything outside portals is, and their attributes are patched.

Fields that nothing tells apart are matched by their writers, which have no
names that the server and the browser share. Where the two render another number
or order of writers, content is built anew: streamed content without a mismatch
report, and at a host outside `Resolve` with one that names the server's. That
does not catch every difference. A field without `id` and `name` can take the
text of another writer's field when as many other writers stand in the same
places, when a writer is in an element that only the browser renders or in a
dormant boundary, when a portal's only writer is in another place, and when a
`<Portal>` is replaced by `DefaultPortal.render()`. Named portals and
`DefaultPortal.render()` under `Resolve` have no streamed content of their own:
if the server rendered some at the host between two other writers, and the
client has another number of them there, all of those are built anew, without a
report. `verifyMarkup` still compares the page with a server render of the
client's state.

After a fully hydrated render, server portal content is removed if the client
has no writer; `verifyMarkup` reports that difference. Content remains visible
while its writer is in a deferred hydration boundary and is claimed on reveal.
Where a portal has several writers, or a `Resolve` is still pending, the server
names each writer's content in comments so that each writer finds its own. With
`deferBelowFold`, a hydrated writer then never waits for one below the fold: its
fields and buttons respond at once. A writer below the fold whose content writes
to a portal is hydrated at once, with the element it is in. The waiting writer's
content stays where the server put it. A click, key press, typing or submit in it
activates the writer's boundary and is handled then. A `<Portal>` that is the only
writer waits the same way.

No comment names the only writer of a `definePortal()` portal, so it does not
wait. Once the root has hydrated, the boundaries that `deferBelowFold` marked are
activated in document order until it has written. If none writes, the content is
removed and reported. One that fails to activate stays dormant and the next is
activated; an interaction with the content tries again. A `focus()` made while
such a boundary mounts, from a ref or a task, also in its portal content, is
undone, and so is the scroll it caused, since nothing of the boundary was asked
for. One made later, from a microtask, a timer or a promise, is not.

A boundary that fails to activate has no handlers, and neither has portal content
waiting for it. A click, key press or submit there that no boundary can be
activated for does what the browser does without script: a link is followed, and
a form is submitted with its submitter. Give a form that must work then an
`action` and a `method`.

Elements named by `skipSelectors` are never activated. Portal content that a
writer in such an element may have written stays visible, but does not respond.

## Static Site Generation (SSG)

SSG pre-renders Askr routes into `.html` files at build time.

### Programmatic API

```ts
import { createStaticGen } from '@askrjs/askr/ssg';
import { createRouteRegistry, route } from '@askrjs/askr/router';

const registry = createRouteRegistry(() => {
  route('/', () => <HomePage />);
  route('/about', () => <AboutPage />);
});

const ssg = createStaticGen({
  registry,
  outputDir: './dist/static',
});

const result = await ssg.generate();
console.log(result.successful, result.totalRoutes);
```

SSG accepts the same synchronous `document` callback, which keeps the route
table shared across SPA, SSR, and SSG while userland still owns the actual HTML
template.

```ts
const ssg = createStaticGen({
  registry,
  outputDir: './dist/static',
  document,
});
```

### CLI SSG

```bash
askr ssg --config ./ssg.config.ts --output ./dist/static
```

### What SSG generates

- Route HTML files: `/` -> `index.html`, `/about` -> `about/index.html`
- Build metadata: `metadata.json` with per-route status, file sizes, and render durations

### Data overrides

Provide route-keyed data when components need pre-supplied values:

```ts
const ssg = createStaticGen({
  registry,
  outputDir: './dist/static',
  dataOverrides: {
    '/': { appName: 'my-site' },
  },
});
```

SSG awaits route expansion and recursively settles every explicitly deferred
loader value before rendering. A rejected deferred value fails that route, and
staged output prevents a partial site from replacing the last complete build.

## See also

- [SSR guide](../guides/ssr.md)
- [SSG guide](../guides/ssg.md)
- [Runtime](./runtime.md)
- [Routing](./routing.md)
- [CLI workflows](https://github.com/askrjs/askr-cli/tree/main/docs/workflows.md)
