# API Overview

This page summarizes the public package entrypoints.

Use subpaths for feature-specific imports.

## Root package: `@askrjs/askr`

Common runtime exports:

- `state()`
- `derive()`
- `selector()`
- `store()` and `unwrap()`; see [stores](../core/runtime.md#stores)
- `batch(fn)` and `untrack(fn)`; see
  [batching and untracked reads](../core/runtime.md#batching-and-untracked-reads)
- `defineScope()`
- `readScope()`
- `getSignal()`
- `createRef()`
- `cspNonce()` reads the request CSP nonce during render; `CspNonceScope` is the
  scope that carries it
- `registerSSRStyle(id, cssText)` adds request-local CSS to the SSR output. It
  does nothing outside an SSR render, so client code can call it without
  importing the SSR renderer. Registering a different `cssText` under an
  existing `id` throws a `RangeError`.
- `RenderDepthError` is thrown when a component tree is too deep for the call
  stack; see [tree depth](../core/rendering.md#tree-depth)
- `configureRenderDiagnostics(options)` configures development render warnings
  and returns a function that restores the previous settings; see
  [runtime enforcement](../concepts/runtime-enforcement.md)
- JSX runtime exports: `jsx()`, `jsxs()`, and `Fragment`
- `createElement(type, props, ...children)`: the classic factory the automatic
  JSX transform (TypeScript, esbuild, Babel, oxc) imports when a `key` follows a
  spread (`<Row {...props} key={id} />`); it drops development `__self` and
  `__source` props

Intrinsic JSX keys accept strings or numbers. The generic `Props` bag also
allows symbol keys for internal keyed frames.

Public types:

- `State`
- `StateSetter`
- `StateTuple`
- `Derived`
- `Selector`
- `Scope`
- `RenderableChild` is the value-child contract for component presentation props
  and layout slots. See [presentation children](../core/rendering.md#presentation-children)
  for accepted values and the distinction from child factories.
- `Props`
  The shared runtime props bag stays intentionally generic. Intrinsic JSX elements layer
  common DOM-style contracts such as `class`, `style`, `ref`, and high-use event handlers on top
  of it, and the JSX runtime gives high-use tags like `a`, `button`, `form`, `input`, `label`,
  `select`, `option`, and `textarea` plus common layout/content tags such as `div`, `span`,
  `section`, `main`, `article`, `header`, `footer`, `nav`, `p`, and headings, along with common
  semantic inline/content tags such as `blockquote`, `code`, `em`, `figure`, `figcaption`, `pre`,
  `small`, and `strong`, plus list, table, output, and common SVG tags such as `ul`, `li`, `ol`,
  `table`, `caption`, `thead`, `tbody`, `tfoot`, `tr`, `td`, `th`, `output`, `svg`, `g`,
  `circle`, `rect`, `path`, and `title`, their own attribute contracts, including table-cell
  props such as `colSpan`, `rowSpan`, `headers`, `scope`, and `abbr`, output props such as
  `htmlFor`, `name`, and `form`, and SVG props such as `viewBox`, `strokeWidth`,
  `strokeLinecap`, `strokeLinejoin`, `fillRule`, and `clipRule`. Compatibility props such as
  `className`, `htmlFor`, and camelCase SVG presentation props (`strokeDasharray`,
  `fillOpacity`, `stopColor`, `clipPath`, `textAnchor`, and the rest of the SVG presentation
  attributes) are normalized to their rendered attribute names, and `xlinkHref`, `xmlLang`,
  `xmlSpace`, and `xmlnsXlink` render as the namespaced `xlink:href`, `xml:lang`, `xml:space`,
  and `xmlns:xlink`. SVG attributes that are camelCase in SVG itself, such as `viewBox` and
  `gradientUnits`, pass through unchanged. Client rendering and SSR apply the same mapping,
  on HTML elements too. Custom elements (tag names containing `-`) skip the SVG mapping and keep
  their prop names. Prefixed names go into the `xlink`/`xml` namespaces only on SVG and MathML
  elements, the same as the HTML parser.
  Attribute aliases do not inherit object properties: ordinary names such as
  `constructor` and `toString` remain literal attributes, and unknown namespace
  prefixes remain unnamespaced. Use `attr:` for names beginning with `_`, which
  SSR otherwise reserves for internal props.

  Values follow the usual JSX conventions on both client and server. A `true` HTML boolean
  attribute renders bare, and `false`, `null`, and `undefined` remove the attribute, except for
  `aria-*` and the enumerated attributes `draggable`, `spellCheck`, `contentEditable`, and
  `writingSuggestions`, where
  `false` renders the literal `"false"`. A numeric `style` entry gets a `px` unit
  (`style={{ width: 10 }}` is `width:10px`) unless the property is unitless (`opacity`,
  `zIndex`, `lineHeight`, `flexGrow`, `fontWeight`, and similar), the value is `0`, or the name
  is a custom property (`--gap`).

  Each `style` entry is one declaration. A value is omitted when it has a `;` outside quotes,
  brackets and comments, has an unfinished or unmatched quote, bracket or comment, or uses a URI
  scheme, a resource-loading function such as `url()`, or `expression()`. An entry with an
  invalid property name is omitted too. A `style` string is written as given, so do not build
  one from untrusted input.

Control flow (`For`, `Show`, `Case`, `Match`) lives only in
`@askrjs/askr/control`, and the data surface lives only in `@askrjs/askr/data`.
Neither is re-exported from the root.

## Feature subpaths

- `@askrjs/askr/boot` - app startup and lifecycle helpers such as `createIsland()`, `createIslands()`, `createSPA()`, `hydrateSPA()`, `cleanupApp()`, `hasApp()`, and `replaceDataRuntime()`
- `@askrjs/askr/components` - `ErrorBoundary`
- `@askrjs/askr/actions` - browser-safe `defineAction`, reactive `action`, and native-first `ActionForm`
- `@askrjs/askr/control` - JSX control-flow helpers
  - For reactive list rows, see the [control-flow guide](../guides/control-flow.md)
    for the `selector()` and thunk-prop patterns. Existing rows rerun with the
    latest row callback when the parent rerenders, and a reactive read inside
    the callback subscribes the row that made it.

- `@askrjs/askr/data` - `createDataRuntime()`, `getDefaultDataRuntime()`, `createQuery()`, `createQueryCollection()`, `createMutation()`, `invalidate()`, `invalidateOnInterval()`, and `refreshOnActivity()`
- `@askrjs/askr/testing` - component harness helpers such as `render`, `renderRoute`, `dispatch`, `flush`, and `cleanup`, plus query fixtures and route warnings
- `@askrjs/askr/resources` - async resource helpers such as `resource`, `watch`, `stream`, `on`, `timer`, `task`, `capture`, `routeActive`, `documentVisible`, and `windowFocused`
- `@askrjs/askr/router` - typed `RouteRef` declarations and destinations, `matchRoute()` for synchronous registry path matching, metadata, critical `routeData`, and deferred `Resolve` boundaries
- `@askrjs/askr/fx` - timing and scheduling helpers
- `@askrjs/askr/ssr` - synchronous rendering plus `renderRouteRequest()` for explicitly deferred Web streams
- `@askrjs/askr/ssg` - static-site generation helpers
- `@askrjs/askr/foundations` - structural primitives such as `layout()`, `Slot`, `Presence`, plus runtime-backed portal helpers like `definePortal`, `DefaultPortal`, and `Portal`
- `@askrjs/askr/foundations/structures` - structural composition and
  `createCollection`, plus `isElement` and
  `cloneElement` for framework-compatible JSX composition
- `@askrjs/askr/foundations/utilities` - prop composition and ID helpers
- `@askrjs/askr/foundations/interactions` - platform internal interaction-policy helpers for sibling UI packages
- `@askrjs/askr/foundations/state` - controllable-state helpers
- `@askrjs/askr/foundations/icon` - platform internal icon contracts for sibling icon packages

The foundations subpaths are described in the [foundations reference](./foundations.md).

- `@askrjs/askr/jsx-runtime` - JSX factory exports plus `JSXElement`, `JSXComponent`, and `JSXElementType`
- `@askrjs/askr/jsx-dev-runtime` - `jsxDEV()`, `Fragment`, and the `JSX` namespace for development JSX transforms; manual JSX type imports belong to `jsx-runtime`

Both JSX runtime entrypoints export the `JSX` namespace used by TypeScript's
automatic JSX transform. Askr does not declare a global `JSX` namespace; import
`type JSX` from `@askrjs/askr/jsx-runtime` when naming JSX types. Standard HTML
and SVG tag names are checked, so a misspelled tag is a type error. Hyphenated
custom-element names remain available with flexible attributes.
Intrinsic `ref` callbacks and object refs use the element type for their tag,
such as `HTMLButtonElement` for `<button>` and `HTMLVideoElement` for `<video>`.
Intrinsic event props cover the DOM `GlobalEventHandlersEventMap`, with
conventional names such as `onAnimationEnd`, `onFocusIn`, and `onDragStart`.
Appending `Capture` selects the capture phase. Pointer-capture event names,
including `onGotPointerCapture`, remain separate events.

## Examples

```tsx run=api-state-derive
import { derive, state } from '@askrjs/askr';

function Counter() {
  // state() and derive() are render-scoped: call them inside a component.
  const [count, setCount] = state(0);
  const doubled = derive(() => count() * 2);

  return (
    <button onClick={() => setCount((value) => value + 1)}>
      Doubled: {doubled()}
    </button>
  );
}
```

```ts
import { createSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';

const registry = createRouteRegistry(() => {
  route('/', () => <Home />);
  route('/about', () => <About />);
});

await createSPA({ root: document.body, registry });
```

## Migration Notes

- Move startup helpers like `createIsland`, `createIslands`, `createSPA`, `hydrateSPA`, `cleanupApp`, and `hasApp` to `@askrjs/askr/boot`.
- Move `ErrorBoundary` to `@askrjs/askr/components`.
- Move `createQuery`, `createMutation`, and `invalidate` to `@askrjs/askr/data`.
- Move `createCollection` to `@askrjs/askr/foundations/structures`.
- The [0.5.0 migration](../migration/0.5.0.md) lists all 31 removed name/path
  pairs, canonical replacements, and the retired `SSGOptions` generic. The
  [complete API review](../development/0.5.0-public-api.md) records all retained
  names and export keys.
- Use the dedicated `@askrjs/askr/foundations/*` subpaths for utilities, interactions, state, and icon helpers.

## Notes

- `For`, `Show`, `Case`, and `Match` are available from `@askrjs/askr/control`.
- `Show` render-function children receive the resolved truthy value, and literal falsey branches are excluded from that callback type when TypeScript can see them.
- A `Scope` component accepts normal renderable children or a zero-argument render callback. Imperative DOM `Node` children are not part of that public contract.
- A change to a provided scope value updates what read it: components, function children, prop bindings, derived values, `selector()` sources and `watch()` sources, including those below an element the provider's render reused. Components between them that do not read the scope are not rerendered by the change unless the provider's render reaches them. Derived values, selectors and watch sources read from the component that declared them.
- Readers the provider's render reaches update in its commit. Those below a reused element update right after it, in the same flush: a ref callback or other work run by that commit can still see their previous content, while `task()` and `watch()` callbacks see the new.
- `ErrorBoundary` protects initial and scheduled descendant renders, including portal content associated with a logical writer or bounded host, and errors thrown by function-valued (reactive) props and function children of those descendants. A failure in portal content reaches the nearest boundary around its writer, however many portals are nested. Without one, a boundary around the host catches what fails while the host itself renders, such as the content's first render there; other failures are reported as they would be outside a portal. A fallback that replaces a `Portal` writer also removes the content it wrote. Without a boundary, a reactive prop or child error is thrown from the update that ran it. Server rendering follows the same rule: the boundary renders its fallback, and without one the render throws. For a failure in portal content the server renders the tree again to place the fallback, so components run more than once on such a page. Hydration of a page with that fallback shows it, but may recreate the nodes that follow it instead of adopting them, so text typed or focus placed there before hydration is lost. `renderToStream()` sends the output from the first `ErrorBoundary` with a portal in it on only once the whole page has rendered. Event handler errors are not render errors: they go to `reportError()` (see [event delegation](../advanced/event-delegation.md#handler-errors)). Fallbacks accept normal JSX boundary content, and the client runtime also allows an imperative DOM `Node` fallback when you need one.
- `Link`, `layout`, `Slot`, `Presence`, and the default portal surfaces accept normal renderable child content. Imperative DOM `Node` children are not part of that public contract.
- Router page components, `lazy()` route components, and router layout functions also return normal renderable content rather than imperative DOM `Node` values.
- `lazy()` preserves its import factory until the route is matched. Call the returned component's `preload()` method when an interaction or application policy should fetch that route earlier.
- `createQuery()` exposes `consistency` plus `staleReason` so settled stale states can be narrowed into `inconsistent`, `aborted`, or `error` without guessing from broad booleans alone.
- `createQueryCollection()` owns a dynamic keyed set of one query definition, bounds collection-started loads and retries, and exposes aggregate results and per-key errors without introducing another cache.
- `createDataRuntime()` creates isolated query and mutation state for tests, embedded apps, and multi-root shells; pass it through data operation options with `runtime`.
- `disposeDataRuntime(runtime)` terminally retires an isolated runtime, clears retained data, and cancels its work. Create a new runtime for later work; the shared default cannot be disposed. See [runtime retirement](../core/data.md#retiring-an-isolated-runtime).
- `resource()` is available from `@askrjs/askr/resources`.
- `renderToString()`, `renderToStream()`, `renderRouteRequestToString()`, and `createStaticGen()` accept route registries captured with `createRouteRegistry()`.
