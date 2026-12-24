# Askr lint rules

Enable the preset in the project's Vite+ config, then run `vp lint`. The rules
resolve Askr import aliases and namespace imports and report on the source
file that owns the finding. For CI, `vp lint --deny-warnings` also fails on
warnings. Use `vp lint --format json` for machine-readable diagnostics.

### Correctness

- `askr/parse-error` reports malformed source before other results can be
  considered complete.
- `askr/no-hardcoded-theme-token` reports `--ak-*` token names in runtime
  JavaScript and TypeScript string, template, and JSX attribute literals. The
  exact `@askrjs/themes` workspace is exempt because it owns those declarations.
  The same rule reports runtime color literals outside framework and theme owner
  packages. Color fixtures are exempt in `test/`, `tests/`, and `__tests__/`
  directories and files ending in `.test`, `.tests`, or `.spec` with a supported
  JavaScript or TypeScript extension, including `.mjs`, `.cjs`, `.mts`, and `.cts`.
  Both `/` and `\\` path separators are recognized. Tests may also name a token
  as the first argument of `element.style.setProperty()` or
  `element.style.removeProperty()` to exercise theme overrides. The rule still
  checks token references in values and other literals. Other rules still run.
- `askr/stable-render-call` enforces stable top-level calls for state, derived
  values, selectors, resources, lifecycle operations, actions, queries, and
  mutations where the AST establishes a component render context. It reports a
  call inside a condition or loop, and a call that an earlier `return`, a
  labelled `break`, or a `throw` caught inside the function can skip. An uncaught
  `throw` is not reported: it discards the render.

  ```tsx
  if (props.hidden) return null;
  const count = state(0); // reported: move it above the return
  ```

- `askr/stable-control-boundary` reports statically resolved `defineScope()`
  calls created conditionally during rendering. `For`, `Show`, and `Case` are
  lazy controls and may be rendered conditionally.
- `askr/render-scope-required` reports render-owned primitives created in
  statically non-render callbacks such as handlers, timers, Promise
  continuations, and task bodies. It also reports module-scope or non-render
  calls to `readScope()`, `getSignal()`, `routeData()`, and `ErrorBoundary()`;
  `readScope()` remains valid in a `resource()` loader.
- `askr/exhaustive-dependencies` compares direct same-component reactive reads
  with literal `resource` and `stream` dependency arrays. Dynamic arrays,
  spreads, and uninvoked nested functions are deliberately skipped.
- `askr/for-row-closure-capture` reports direct reactive reads and one-hop
  snapshots captured by a `For` row renderer. Function-valued JSX props remain
  valid.
- `askr/state-access` reports state getters used without calling them and
  setters called without a value or updater.
- `askr/state-render-write` reports state mutation during the owning component's
  render while allowing updates in event callbacks.
- `askr/resource-cancellation` and `askr/data-cancellation` report fetch-based
  resource, query, and mutation loaders that do not forward their cancellation
  signal.

  `askr/data-cancellation` also recognizes direct, statically named calls on a
  canonical `createClient()` result and calls to a `createFetch()` result from
  `@askrjs/fetch`. Pass the query context's signal, or the mutation's second
  context parameter signal, in each request input:

  ```ts
  const records = createQuery({
    key: "records",
    fetch: ({ signal }) => client.records({ signal }),
  });
  ```

  Import aliases, namespace imports, function declarations and const local
  loaders retain their ownership. Const aliases of Fetch factories, clients,
  operation contexts, signals and request inputs are followed for up to eight
  links; cycles and longer chains remain unknown. Mutable loader variables are
  skipped. An unrelated variable named `signal` does not satisfy the rule, and
  forwarding to one request does not cover another request. Literal operation
  options and request inputs are evaluated in overwrite order. A later unknown
  options spread invalidates an earlier loader; a later explicit loader restores
  it. For request inputs:
  `{ ...input, signal: wrong }` reports, while `{ signal: wrong, ...input }`
  remains unknown and is accepted. Computed literal `context["signal"]` and
  signal destructuring are supported. Observed writes or escapes invalidate a
  const request object's initializer; mutable and opaque signal expressions
  (including composed signals) remain unknown. Unknown inputs, dynamic endpoints,
  unresolved clients/service calls and uninvoked nested callbacks are skipped.
  The rule does not follow a request into a service function or prove runtime
  cancellation. It reports one concrete offending request per loader and
  emits a warning. Use `vp lint --deny-warnings` to make warnings fail the command.

- `askr/for-contract` requires `each`, an item renderer, and exactly one of
  `by` or `byIndex`.
- `askr/control-contract` validates required `Show` and `Match` conditions and
  direct `Case`/`Match` structure; `Case` otherwise permits only null, false,
  and whitespace children.
- `askr/stable-module-identity` reports `lazy()` and `defineScope()` created
  directly during a proven component render.
- `askr/no-async-component` reports async JSX components.
- `askr/route-registry` keeps route DSL calls inside a synchronous
  `createRouteRegistry()` definition. It follows workspace function arguments
  through synchronous registry factories and directly invoked helpers, including
  local imports. Nested timers, event handlers, and uninvoked functions do not
  inherit registry ownership. Unresolved callable definitions and external
  factory flow remain uncertain rather than producing a definite misuse error;
  missing, statically non-callable, and async definitions still produce errors.
  Parameter forwarding is bounded to 16 steps and stops at cycles.
- `askr/route-path-syntax` mirrors the runtime's static path validation,
  including leading and duplicate slashes, complete `{name}` interpolation,
  non-empty unique parameter names, final named splats, and non-empty page
  paths. A relative `route()` path is reported only when the call can be shown
  to run outside every `page()` scope. A call whose parent cannot be traced,
  such as one in a helper built by a factory, may be a child route.
- `askr/route-scope-structure` follows named definitions and groups to report
  nested pages, duplicate page indexes, and absolute child routes. A proven
  child-route leading slash has a safe fix.
- Route path fixes are offered only when the result is certain. A leading slash
  is added or removed only when every use of the call's enclosing functions is
  visible and in the same scope. Exported helpers are reported without that fix.
  `:name` is rewritten only when it is a whole segment.
- `askr/link-contract` requires one unambiguous destination, rejects the
  runtime's unsafe URL schemes, and checks static `to(routeRef, { ... })`
  parameter objects against workspace route declarations. Dynamic objects and
  spreads are deliberately skipped. Relative links plus `http`, `https`,
  `mailto`, `tel`, and `sms` remain valid.
- `askr/no-slot-style-override` rejects non-empty `class` and `className` props
  on fully themed floating-layer content and overlay components. Customize the
  owning theme tokens instead. Components with a spread are skipped because
  the analyzer cannot prove the final prop set.
- `askr/block-layout-authority-conflict` warns when `Block` combines a
  non-empty `class` or `className` with `direction`, `align`, `justify`, `gap`,
  or `wrap`. Choose either the class or the component props as the element's
  flex-layout authority. Components with a spread are skipped.
- `askr/query-key-contract` reports directly provable nondeterministic and
  Symbol query key/scope parts; dynamic values are left alone.
- `askr/import-subpath` groups named root imports by their owning public Askr
  subpath in one transactional fix per declaration while retaining aliases,
  type modifiers, and valid root specifiers. It routes lazy controls to
  `@askrjs/askr/control` and query APIs and types to `@askrjs/askr/data`.
- `askr/no-effect-data-loading` reports direct fetch-to-component-state flows
  in `task()` callbacks; arbitrary service-call inference is intentionally out
  of scope.
- `askr/testing-contract` requires a synchronous `flush()` or `result.flush()`
  between canonical testing `dispatch()` and the next assertion in a block.
- `askr/boot-registry` requires an explicit registry and an observed Promise for
  `createSPA()` and `hydrateSPA()`.
- `askr/ssr-browser-global` reports unguarded browser globals in SSR and SSG
  modules.

- `askr/lifecycle-contract` validates lifecycle targets, events, callbacks, and intervals.
- `askr/stream-contract` validates stream source functions and options.
- `askr/data-contract` checks required query and mutation options.
- `askr/invalidation-contract` checks that invalidation prefixes, scopes, and intervals are concrete and non-empty.
- `askr/route-loader-cancellation` reports direct requests that drop the route loader's signal.
- `askr/watch-cancellation` reports direct requests that drop the watch callback's signal.
- `askr/mutation-invalidation` reports an `affects` callback without `afterSuccess: "invalidate"`.
- `askr/island-contract` checks island roots, synchronous components, and routing boundaries.
- `askr/execution-model` reports mixed routed SPA boot and island boot in one workspace.
- `askr/action-contract` checks action IDs, schemas, and invalidation prefixes.
- `askr/action-promise` requires observing or explicitly discarding an action submit promise.

### Performance

- `askr/render-allocation` reports repeated allocations during render that can be hoisted or memoized.

- `askr/prefer-for` reports JSX `.map()` only when its receiver is proven to be
  an Askr state-backed reactive collection. Static array transforms remain
  valid.
- `askr/stable-key` reports index-returning `by` functions.
- `askr/stable-dependencies` reports object, array, function, and constructor
  allocations in resource dependency arrays.

### Configuration

- `askr/framework-config` validates the Askr JSX import source and detects a
  declared `@askrjs/vite` dependency that is absent from `vite.config.*`.
  When `tsconfig.json` only references other configs, the JSX import source is
  read from the referenced configs that include the TSX files.

## Fixes

`vp lint --fix` can normalize route paths, convert route parameter syntax,
remove a leading slash from a proven child route, and split misplaced imports
into public subpaths. For `askr/framework-config`, follow the diagnostic to
update the TypeScript or Vite configuration. Askr JSX uses
`compilerOptions.jsx: "react-jsx"` and
`compilerOptions.jsxImportSource: "@askrjs/askr"`.

Framework tools can call
`runAnalysis({ cwd, check: false })` from `@askrjs/lint/project` to apply
mechanical source and supported plain-JSON TypeScript configuration fixes in
one transaction. Use `check: true` for a read-only report.

## Protected registries

Opt in by setting `lint.settings.askr.protectedRegistries` in `vite.config.ts`:

```ts
lint: {
  ...askrLint,
  settings: {
    askr: {
      protectedRegistries: [{ file: "src/routes.ts", export: "reports" }],
    },
  },
},
```

Paths name source files relative to the workspace root, without globs. Use a
named export or `"default"` for a canonical `createRouteRegistry()` call held by
a const binding or exported directly. Aliased exports and canonical import
aliases work. The definition must be a synchronous function authored in the
selected workspace; directly called same-workspace helpers are followed.
Generator and async definitions are unsupported. Call arguments are evaluated
in the caller's access scope; passing a function does not invoke its body.
Malformed, duplicate, missing or unsupported selected identities produce a
configuration error, including when diagnostics are off. Identities belonging
to unselected workspaces are left for their owning workspace's analysis.

The rule warns for each statically known `route()`, `index()` or `fallback()`
leaf without a callable `auth` requirement or non-empty `policies` array, either
on the leaf or inherited from a `group()` or `page()`. Equal paths in other
registries keep their own access scope. Public registries produce no findings
unless explicitly listed. Empty or absent configuration keeps this check off.

This is a check for authored policy presence. It does not assess policy strength,
evaluate grants or prove backend authorization. An allow-all policy still meets
this structural check. `appMeta.requiredGrants` is presentation metadata and
does not count as an access policy. Literal options respect overwrite order;
opaque options, unknown spreads, getters and dynamic callbacks are skipped
conservatively. Uninvoked callbacks are not route definitions. No automatic
policy or source fix is generated. Set the severity in Vite+ with `lint.rules["askr/route-access-policy"]`.
