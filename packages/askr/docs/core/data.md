# Core: Data

State management and async data primitives in Askr.

## State

Local component state uses `state()`.

```tsx run=data-state
import { state } from '@askrjs/askr';

function Counter() {
  // state() is render-scoped: call it inside a component.
  const [count, setCount] = state(0);

  // count() reads the current value; setCount() takes a value or an updater.
  return (
    <div>
      <output>{count()}</output>
      <button onClick={() => setCount(1)}>Set to 1</button>
      <button onClick={() => setCount((n) => n + 1)}>+1</button>
    </div>
  );
}
```

`state()` returns a callable, iterable state cell. Destructure it as a
`[getter, setter]` tuple as above, or retain the cell and use `count()` with
`count.set(1)`; both forms are equivalent. If the state value itself is a
function, replace it with updater form such as `setHandler(() => nextHandler)`.
The callable and setter are the public state interface; subscription bookkeeping
is managed by the runtime.
The `watch()` source type likewise exposes only its callable read signature.

## Derived state

`derive()` creates a computed value that re-evaluates when upstream state changes.

```tsx run=data-derive
import { derive, state } from '@askrjs/askr';

function DoubledCounter() {
  const [count, setCount] = state(0);
  // doubled() automatically updates when count() changes
  const doubled = derive(() => count() * 2);

  return (
    <button onClick={() => setCount((n) => n + 1)}>
      {count()} doubled is {doubled()}
    </button>
  );
}
```

Two-argument form separates the source read from the mapping function (like
every `state()` and `derive()` call, this runs inside a component):

```ts
const [user, setUser] = state({ name: 'Alex', age: 28 });
const isAdult = derive(
  () => user(),
  (u) => u.age >= 18
);
```

## Async data - resource()

`resource()` handles async data loading tied to component lifecycle.
It manages loading state, cancellation, and errors automatically.
Use `@askrjs/askr/data` for query and mutation state, and keep `resource()`
for lifecycle-aware async work.

```ts run=data-resource-user-card
import { resource } from '@askrjs/askr/resources';

function UserCard({ id }: { id: string }) {
  const user = resource(
    () => id,
    async (currentId, { signal }) => {
      const res = await fetch(`/api/users/${currentId}`, { signal });
      return res.json();
    }
  );

  if (user.error) return <div>Failed to load user</div>;
  if (user.pending || !user.value) return <div>Loading...</div>;
  return <div>{user.value.name}</div>;
}
```

### Resource result shape

| Field       | Description                                              |
| ----------- | -------------------------------------------------------- |
| `value`     | Latest resolved value, or `null` before first resolution |
| `pending`   | `true` while in-flight for the current generation        |
| `error`     | Latest error, or `null` when healthy                     |
| `refresh()` | Cancel in-flight work and re-run the loader              |

### Cancellation

The `signal` parameter is an `AbortSignal`. Pass it to `fetch()` and any other cancellable
APIs. When the source changes or the component unmounts, in-flight work is
cancelled automatically.

The source-driven form reads its source in a positional component render and
starts the new loader after a successful commit. The
`resource(loader, deps)` form remains available; its dependency
change takes effect only when the render commits. If that render rolls back,
the committed deps and resource value remain in force.

## Minimal data layer

For app data, use the thin query and mutation primitives from `@askrjs/askr/data`.
They are intentionally small: keyed caching, prefix invalidation, explicit
eventual-consistency signaling, and an optional data runtime for cache isolation.

### Data runtimes

The default data runtime is enough for one app instance. Use `createDataRuntime()`
when tests, embedded apps, or multi-root shells need isolated query and mutation
state:

```ts
import { createDataRuntime, createQuery, invalidate } from '@askrjs/askr/data';

const dataRuntime = createDataRuntime();

const user = createQuery({
  runtime: dataRuntime,
  key: 'user:123',
  fetch: ({ signal }) => userService.getUser('123', { signal }),
});

invalidate('user:', { runtime: dataRuntime });
```

To isolate a whole routed app, pass the runtime to `createSPA({ dataRuntime })`
or `hydrateSPA({ dataRuntime })`. The app then uses it everywhere: hydration
seeds it from the server payload, `createQuery()` calls in route components
read it without an explicit `runtime` option, and route `preload` hooks
prefetch into it on the initial route and on every client navigation.

#### Retiring an isolated runtime

`disposeDataRuntime(runtime)` synchronously and permanently retires a runtime
created by `createDataRuntime()`. Use one runtime per request, test, or isolated
application owner and retire it when that owner no longer needs its data:

```ts
import { createDataRuntime, disposeDataRuntime } from '@askrjs/askr/data';

const runtime = createDataRuntime();
try {
  // Pass runtime to the request's prefetch and rendering operations.
} finally {
  disposeDataRuntime(runtime);
}
```

Retirement aborts query, mutation, and prefetch signals, stops collection queues,
and clears cached, hydrated, and prefetched data. Retained query handles, including
ones evicted from the cache, expose `data: null`, an `AbortError`, and the existing
settled stale/error state. Existing mounted hooks can read those terminal handles
again so cleared content can render; they cannot redefine or restart work.
Collections become empty and settled. Mutations clear their result/error to idle
and run each active optimistic rollback once.

Pending query `refresh()` promises complete promptly, following the existing
void/abort completion contract. Pending mutation `execute()` and prefetch callers
reject promptly with `AbortError`, even if application work ignores its signal.
For a native runtime, prefetch `context.signal` is the effective signal composed
from caller cancellation and runtime retirement, and is the signal passed to the
fetcher/server handler. Disposing the runtime does not abort the caller's own
signal. Code that needs to inspect the signal used by a prefetch should read
`context.signal` rather than assume it is the original caller signal.
Late success, failure, consistency/reconciliation, and mutation `affects` callbacks
cannot publish data or start new work. Disposal cannot undo an already committed
remote write; ordinary mutation `abort()` retains its existing write-invalidation
semantics.

New query/mutation/collection handles, new prefetch contexts or calls, hydration,
explicit invalidation, and old-handle refresh/retry/execute calls reject with a
corrective error. Dehydration returns an empty object. Direct writes to the public
maps after retirement are outside this contract and do not revive readers.
Create a new isolated runtime for later work; disposal is not a reset operation.

Old activity and interval callbacks become inert. Their DOM listeners and timers
remain component-owned until normal component cleanup; disposing data does not
unmount an application. Repeated disposal and later component cleanup are safe.
If a rollback throws, disposal still drains the other owners and clears the maps
before rethrowing that failure (or an `AggregateError` for multiple failures).
Another isolated runtime remains independent.

The process-wide `getDefaultDataRuntime()` singleton cannot be disposed: create an
isolated runtime when explicit retirement is required. Structural, hand-built
runtime containers are also rejected by this operation.

#### Replacing an application's data owner

Use `replaceDataRuntime(root, next)` from `@askrjs/askr/boot` when a mounted
`createSPA`, `hydrateSPA`, or island changes identity. The root is the container
element or its element ID (with an optional leading `#`), as with `cleanupApp`.
The replacement must be a live runtime returned by `createDataRuntime()`.

```ts
import { replaceDataRuntime } from '@askrjs/askr/boot';
import { createDataRuntime, disposeDataRuntime } from '@askrjs/askr/data';

// previousRuntime is exclusively owned by this application.
function changeIdentity(previousRuntime: ReturnType<typeof createDataRuntime>) {
  const next = createDataRuntime();
  replaceDataRuntime('app', next);
  disposeDataRuntime(previousRuntime);
  return next;
}
```

Replacement synchronously renders the existing tree with its new data owner.
Implicit query, mutation and collection hooks bind to it, as do subsequent
navigation loaders and prefetch contexts. Current route data, registry, auth,
framework/hydration resources, DOM identity and component state remain in place;
local state is not an identity-data erasure mechanism. Pending navigation resolved
under an earlier app owner cannot publish a route, redirect, metadata or history.
After a deferred auth, policy or preload settles, an obsolete navigation cannot
publish auth or start further policies, preloads or loaders.
This remains true when switching A to B and back to A. Replacing an app with its
current live runtime is a no-op. Other roots and server request runtimes remain
independent; replacement never falls back to the shared default.

Replacement does not dispose its previous runtime, which may have other owners.
Retained query and mutation handles stay bound to that runtime. A component-owned
collection detaches and clears its entries when its replacement commits; a failed
render preserves the old collection. Dispose an exclusively owned old runtime in
the same synchronous identity-change operation to clear its data and cancel its
work using the terminal rules above. Explicit `runtime` options
continue to use their explicitly supplied owner.

Invalid roots, structural runtimes and disposed replacements fail before changing
the app. A render or reversible DOM-write failure restores the previous app owner
and DOM; neither runtime is disposed. Provisional initial-data reads or fetches may
have touched the next runtime's cache; rollback does not restore a cache snapshot.
Replacement does not yield while preparing
or applying the transaction, so a pending old navigation that settles during a
failed render can continue after rollback. Lifecycle failures after a successful
commit are reported by throwing to the caller and leave the committed replacement
in place, following the existing root commit contract. Call this operation from
application/event code, rather than reentering it during component rendering or
an active navigation commit.

### Route loader results

Route `loader` results in the browser are cached in the same data runtime, under
keys that begin with `route-data:`, and are removed by `invalidate()` with a
matching prefix. See the [router reference](../reference/router.md#loader-cache).

### Queries

```ts
import { createQuery, invalidate } from '@askrjs/askr/data';

type User = {
  id: string;
  name: string;
  version: number;
};

const expectedVersion = 3;

const user = createQuery<User>({
  key: 'user:123',
  fetch: ({ signal }) => userService.getUser('123', { signal }),
  isConsistent: (data) => data.version >= expectedVersion,
  reconcile: () => true,
});

if (user.consistency === 'pending-write') {
  // Saved, syncing...
  user.data.id;
}

if (user.consistency === 'refreshing') {
  // Previous data is still available while a refresh is in flight.
  user.data.id;
}

if (user.loading) {
  // First load has not produced any data yet.
  user.data; // null
}

if (user.consistency === 'stale' && user.error === null) {
  // The value is available, but it is known to be stale or inconsistent.
  user.data.id;
}

if (user.staleReason === 'inconsistent') {
  // The fetch resolved, but the value did not satisfy isConsistent().
  user.data.id;
}

if (user.staleReason === 'aborted') {
  // A refresh was canceled with an abort-like error, so the last value stays visible.
  user.data.id;
}

if (user.staleReason === 'error') {
  // Query errors always surface through a stale, non-refreshing state.
  console.error(user.error);
}

invalidate('user:');
```

Pass `skipInitialFetch: true` to either `createQuery()` overload to defer a new
client query's first fetch until `refresh()` or invalidation requests it.
Defined queries never fetch during server rendering, including when this
option is explicitly `false`.
An `initialData` value seeds a new query as fresh without an initial fetch.
For defined queries, hydrated or prefetched data takes precedence over that
caller-supplied fallback. `refresh()` can replace either seed on demand.

Query state is shared by key through a simple in-memory cache. `refresh()` returns a promise,
preserves the last value while refreshing, and surfaces `fresh`, `stale`, `refreshing`, and
`pending-write` explicitly through `consistency`. `loading` represents the first unresolved
load only, while `refreshing` and `pending-write` always imply `stale: true` and keep the
previous value available. A mutation-driven invalidation commits `pending-write` first, then
moves to `refreshing` when the confirming fetch starts.
`staleReason` narrows settled stale states into `inconsistent`, `aborted`, or `error`.
If the scheduler clears or rejects a queued query before its fetch starts, the
associated refresh promise settles without fetching or replacing the current data.
A later refresh can schedule normally. Development admission errors still throw
synchronously; cancellation also settles a shared promise when it owns a queued
invalidation replacement or reconciliation retry. Clearing queued work does not
publish a new query state: if invalidation already aborted a running request, its
last snapshot can still report `refreshing` until a later explicit refresh.
Late results or errors from the aborted request cannot replace that snapshot,
even if its fetch ignores the abort signal.
Invalidation retires an in-flight result immediately, including one whose
promise has settled but whose continuation has not yet published its data.

Manual calls to `refresh()` coalesce while a request is pending. `invalidate()`
is the distinct operation that replaces stale work; rapid invalidations before
the replacement begins coalesce into the latest queued refresh. A `reconcile` callback may
be async; its decision is awaited before any retry is scheduled, and a thrown
consistency or reconciliation callback becomes a terminal stale error.
The key also defines the query contract itself. The reader that first defines a key owns
its definition: each of that reader's renders replaces `fetch`, `isConsistent`, and
`reconcile`, so inline callbacks are idiomatic and the next fetch always uses the latest
render's closures. An in-flight fetch keeps all three callbacks it started with, so its
result is checked and reconciled by the definition that fetched it. Like `resource()`
loaders, a render that throws after calling `createQuery()` still leaves its new definition
in place until the reader's next render. If other readers share the key, keep their
callbacks aligned with the owner's; development builds warn once, after the current render
work settles, when a remaining reader defines the key differently. A reader that replaces
the owner in the same update (such as a keyed `For` row swap) is not a conflict. When the
owning reader unmounts, a remaining reader's latest definition takes over immediately, so
invalidations and refreshes never run an unmounted reader's callbacks.
By default, the last reader's unmount evicts the query immediately. Set
`gcTime` to a finite, non-negative number of milliseconds to retain a settled
value in that data runtime's cache. A new reader before the deadline sees the
cached value and supplies the next fetch definition; the timer restarts after
its last unmount. An in-flight refresh is aborted when the last reader leaves,
and queued starts are cancelled before they can call that reader's fetcher.
Retained data from an aborted refresh becomes settled stale data with
`staleReason: 'aborted'`; a new reader can refresh it on demand.
Invalidating an inactive retained key evicts it instead of fetching through an
unmounted reader's callback.
Outside a component, a query handle remains usable after its cache lookup
entry expires. The default ownerless cache lifetime is five minutes, so
runtime-scoped invalidation can still reach it. Set `gcTime: 0` to skip caching
or another finite `gcTime` to change that interval. Server rendering
keeps its request-local entry through dehydration.
`createQueryCollection()` entries follow the same rules: each collection update redefines
its entries, so `retry()` and invalidation fetch with the entry's current `input`.
`stale` covers either a value that still exists but is known to be inconsistent, or an error
state after a failed fetch or refresh. Failed refreshes can still keep the last good value in
`data`, while a failed first load leaves `data` as `null`. Abort-like refresh cancellations also
surface as stale-with-value so apps can keep rendering the last committed data. Queries reserve `null` as the
"no successful value yet" sentinel, so model empty results explicitly instead of returning
`null` or `undefined` from `fetch()`. Nullish thrown values are normalized before they reach
`error`, so any surfaced query error is always non-null.

A reusable `defineQuery()` definition receives its input and the request context as
separate arguments: `fetch(input, { signal })`. The input is passed through unchanged, so
primitive inputs work and an input field named `signal` is never replaced by the abort
signal.

```ts
import { createQuery, defineQuery } from '@askrjs/askr/data';

const userById = defineQuery({
  key: (id: string) => `users:${id}`,
  fetch: async (id, { signal }) => {
    const response = await fetch(`/api/users/${id}`, { signal });
    return (await response.json()) as { id: string; name: string };
  },
});

const user = createQuery(userById, '123');
```

### Dynamic query collections

Use `createQueryCollection()` when one component owns a changing set of inputs
for one `QueryDefinition`. The collection uses the same `DataRuntime` cache and
query cells as `createQuery()`, while bounding the first loads and collection
retries that it starts:

```tsx
import { state } from '@askrjs/askr';
import { createQueryCollection, defineQuery } from '@askrjs/askr/data';

const schemaByDatabase = defineQuery({
  key: ({ database }: { database: string }) => `schemas:${database}`,
  fetch: async ({ database }, { signal }) => {
    const response = await fetch(`/api/databases/${database}/schema`, {
      signal,
    });
    return (await response.json()) as { tables: readonly string[] };
  },
});

function SchemaBrowser() {
  const databases = state(['postgres', 'analytics', 'warehouse']);
  const catalogs = createQueryCollection({
    query: schemaByDatabase,
    inputs: () => databases().map((database) => ({ database })),
    key: ({ database }) => database,
    concurrency: 3,
  });

  return (
    <ul>
      {catalogs.entries.map(({ key, query }) => (
        <li key={key}>
          {key}: {query.data?.tables.length ?? 'loading'}
        </li>
      ))}
    </ul>
  );
}
```

`entries` preserves the input order and exposes each underlying `query`.
`results` and `errors` are keyed maps containing settled data and per-key
errors. `loading` is true while any entry is loading or refreshing, and
`settled` is its inverse. Use `retry(key)` to retry one entry through the
collection's concurrency queue.

Collection identity and lifecycle are deterministic:

- The first input for a duplicate collection key wins. Reordering a key keeps
  its query reader; changing the query key for that collection key replaces it.
- Growth starts only uncached entries. Shrinkage detaches removed readers and
  aborts their work when the collection held the last cache reader.
- Component unmount detaches every reader, cancels queued starts, and aborts
  in-flight work that no other query reader owns.
- Query-definition keys still own cache identity, request deduplication,
  freshness, and prefix invalidation. Two collection keys that resolve to the
  same query key share one query cell.
- `concurrency` defaults to 4 and must be a positive integer. It bounds initial
  collection loads, `retry()` calls, and invalidation refetches for entries
  attached to the collection. Repeated invalidations of a queued entry
  coalesce. A queued entry with data retains that data and reports
  `refreshing: true` and `stale: true`; with no data it reports `loading: true`.
  `markPendingWrite` remains visible as `consistency: 'pending-write'` while
  the entry waits for a slot.
- When a query is shared with a plain reader, invalidation uses the collection
  queue and both readers observe the same queued state. When two collections
  share a query, the collection with the smaller concurrency limit schedules
  its invalidation; each collection bounds the work it starts. Direct
  `entry.query.refresh()` remains immediate and is outside collection limits.
- During SSR and SSG rendering, the collection reads hydrated query data but
  does not start client fetches. Prefetch the definition's inputs into the
  request-owned runtime before rendering.
- On the client, a new collection entry consumes its hydrated query data the
  same way a `createQuery()` reader does (see "Hydrated query data" in the
  platform recipes guide).

### Query UI cookbook

Use the explicit query fields directly in app UI:

```tsx
import type { Query } from '@askrjs/askr/data';

type User = {
  id: string;
  name: string;
};

function UserPanel({ user }: { user: Query<User> }) {
  if (user.loading) {
    return <section>Loading user...</section>;
  }

  if (user.staleReason === 'error' && user.data === null) {
    return (
      <section>
        <p>Could not load user.</p>
        <button onClick={() => void user.refresh()}>Retry</button>
      </section>
    );
  }

  const status =
    user.consistency === 'pending-write'
      ? 'Saved, syncing...'
      : user.refreshing
        ? 'Refreshing...'
        : user.stale
          ? 'Showing stale data'
          : 'Up to date';

  return (
    <section>
      <h2>{user.data.name}</h2>
      <p>{status}</p>
      {user.staleReason === 'error' ? <p>Refresh failed.</p> : null}
      <button onClick={() => void user.refresh()} disabled={user.refreshing}>
        Refresh
      </button>
    </section>
  );
}
```

- First load: show loading UI when `loading` is true and `data` is `null`.
- Error before data: show a first-load error state and wire retry to `refresh()`.
- Error after data: keep previous data visible, show the error context, and allow retry.
- Background refresh: keep rendering `data`; use `refreshing` for subtle progress.
- Stale data warning: when `stale` is true, keep visible data and explain the stale reason.
- Mutation pending-write: treat `pending-write` as saved locally but still syncing.

After a mutation, invalidate affected query prefixes:

```ts
import { createMutation, invalidate } from '@askrjs/askr/data';

type UserInput = {
  id: string;
  name: string;
};

type User = UserInput & {
  version: number;
};

const saveUser = createMutation<UserInput, User>({
  action: async (input, { signal }) => {
    const res = await fetch(`/api/users/${input.id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
      signal,
    });
    return res.json();
  },
  affects: (input) => [`user:${input.id}`],
  afterSuccess: 'invalidate',
});

invalidate('user:', { markPendingWrite: true });
```

For feature-local query prefixes, use `queryScope(namespace)` to build canonical keys.
The namespace must be non-empty after trimming:
Array parts include every position: a missing element in a sparse array is
encoded like an explicit `undefined` at that index. Empty arrays remain
distinct, and existing dense-array key strings are unchanged.

```ts
import { queryScope } from '@askrjs/askr/data';

const admin = queryScope('admin');
admin.invalidate(['buckets', 'main']);
```

For invalidation that may run after `await`, bind the scope to the app's data
runtime when creating it: `queryScope('admin', { runtime: dataRuntime })`.
The returned `invalidate()` uses that runtime even when no app render context is
active. A runtime passed to an individual `scope.invalidate()` call overrides
the bound runtime. Plain `invalidate()` still needs an explicit `{ runtime }`
after an asynchronous boundary when the app uses a custom data runtime.

The raw `invalidate(prefix)` API matches whole `:`-delimited key segments. A
key matches when it equals the prefix or continues it at a `:` boundary, so
`invalidate('user:1')` matches `user:1` and `user:1:permissions` but not
`user:10`, and `invalidate('user')` matches `user:2` but not `users`. A prefix
that ends in `:` (such as `invalidate('user:')`) matches every key below it.
`queryScope()` keys and prefixes always end in `:`, and scoped keys encode
segment boundaries so a `user` scope never invalidates a `users` scope.

Only `:` is a segment boundary. Keys built with other separators no longer
match by raw text: `invalidate('/api/users')` does not match `/api/users/1`,
and `invalidate('a.b')` does not match `a.b.c`. Use `:`-delimited keys (or
`queryScope()`) for anything you want to invalidate as a group. The same
segment rule applies to `invalidateOnInterval(prefix)` and to the prefixes a
mutation returns from `affects`.

Invalidation listeners exist only for testing: `createInvalidationRecorder()`
from `@askrjs/askr/testing` registers one, and it records invalidations from
every data runtime until `stop()`. When no listener is registered (the normal
case outside tests), invalidation skips listener dispatch and cascade
bookkeeping entirely.

Registered listeners run synchronously and may invalidate a different prefix
to form a short, acyclic cascade. Re-entering a prefix that is already active
throws an Askr cyclic-cascade error naming that prefix. Cascades with changing
prefixes are capped at 100 nested events and fail with an Askr depth diagnostic
instead of exhausting the JavaScript call stack. Keep application invalidation
graphs acyclic and bounded.

For route-owned dashboards, use the small route-aware invalidation helper:

```tsx
import { invalidateOnInterval } from '@askrjs/askr/data';

function DashboardPage() {
  invalidateOnInterval('dashboard:', {
    intervalMs: 30000,
    activeOn: ['/', '/admin'],
    visibleOnly: true,
  });

  return <main>Dashboard</main>;
}
```

### Refresh when returning to a view or reconnecting

Call `refreshOnActivity(prefix, options)` in a component to refresh its runtime's
live queries on browser activity. Prefix matching follows `invalidate()`.

```tsx
import { refreshOnActivity } from '@askrjs/askr/data';

function DashboardPage() {
  refreshOnActivity('dashboard:', { staleTimeMs: 30_000 });
  return <main>Dashboard</main>;
}
```

`staleTimeMs` is required. A number measures age since the last successful,
consistent fetch completed, or since initial/hydrated data entered the query
cache. Existing stale/error data is eligible immediately. Use `0` or `'always'`
to request refresh on every event. This age policy does not change the public
query `stale` flag. Hydration has no server timestamp, so its age begins locally.

By default, the helper listens to window `focus`, document `visibilitychange`
when the document is visible, and window `online`. Hidden focus events are
ignored. Set `focus: false` to disable both focus and visibility listeners, or
`online: false` to disable reconnect hints. `enabled: false` disables all three
without changing hook order. `online` is only a connectivity hint; the service
may still be unreachable and normal query error handling applies.

Listeners attach after component commit and are removed on disposal. Each
registration uses the owning app's data runtime unless `runtime` is explicit.
SSR and Node setup access no browser globals. Ownerless cached cells and queries
with `skipInitialFetch: true` stay inactive; use their explicit `refresh()` when
needed. Multiple readers and overlapping events share existing work, including
an initial load or queued collection refresh, and preserve collection concurrency.

`invalidateOnInterval()` retains its existing behavior: its timer invalidates
and can supersede a running request. Activity refresh respects work already
started by that timer. Both update the same query cache; a successful interval
fetch resets the age used by activity refresh. Neither helper creates a second
fetch pipeline.

### Server queries and hydration

`serveQuery(query, handler)` pairs a `defineQuery()` definition with the server
handler that resolves it, and `defineServerQueries(...entries)` collects those
pairs into the registry that SSR and SSG prefetching use.
`createQueryPrefetchContext(options?)` builds the context that
`prefetchQuery()` fills ahead of render.
Aborting the context signal cancels that caller's prefetch. If it started the
fetch and the fetch ignores the signal, `prefetchQuery()` resolves `false` and
a late value is not cached. Aborting a joiner rejects that call with its signal
reason. Fetch errors that arrive before cancellation wins still reject.

`dehydrateDataRuntime(runtime)` snapshots a runtime's query cache for
transport, and `hydrateDataRuntime(runtime, data)` loads that snapshot into a
client runtime. `hydrateSPA()` does this for you; call them directly only when
you move query data yourself. See the [platform recipes](../guides/platform-recipes.md)
for a complete server-query setup.

### Query test fixtures

Use `@askrjs/askr/testing` for query-shaped test fixtures in page and component tests:

```ts
import { mockQuery } from '@askrjs/askr/testing';

const freshUser = mockQuery({ id: '123', name: 'Ada' });
const loadingUser = mockQuery.loading();
const refreshingUser = mockQuery.refreshing({ id: '123', name: 'Ada' });
const failedUser = mockQuery.error(new Error('boom'), {
  id: '123',
  name: 'Ada',
});
```

Call `mockQuery(data, options?)` for a fresh fixture. Use its state builders
for loading, refreshing, stale, pending-write, and error fixtures.

### Mutations

```ts
import { createMutation } from '@askrjs/askr/data';

type User = {
  id: string;
  name: string;
  version: number;
};

const saveUser = createMutation<{ id: string; name: string }, User>({
  key: 'user/save',
  action: (input, { signal }) => userService.updateUser(input, { signal }),
  affects: (input, result) => ['user:123'],
  afterSuccess: 'invalidate',
});

await saveUser.execute({ id: '123', name: 'Ada' });

if (saveUser.status === 'success') {
  saveUser.result.id;
}

if (saveUser.status === 'error') {
  console.error(saveUser.error);
}
```

For immediate feedback, `optimistic(input, { signal })` runs before `action`
and may return a synchronous rollback function. Askr calls that rollback once
if the write fails or is explicitly aborted; a successful write keeps the
optimistic change and then applies `afterSuccess` invalidation. If the optimistic
callback aborts or resets the mutation, Askr rolls back its change and does not
start the action. Cancellation before a result is published rejects the pending
execution even if the action has already returned; a successful write still
triggers its configured query invalidation. For example,
with the value and its write count together in one `state()`, so that both last
across renders:

```tsx
import { state } from '@askrjs/askr';
import { createMutation } from '@askrjs/askr/data';

function NameEditor() {
  const displayedName = state({ text: 'Ada', write: 0 });
  const saveName = createMutation({
    action: (name: string, { signal }) =>
      userService.saveName(name, { signal }),
    optimistic: (name) => {
      const previous = displayedName();
      const write = previous.write + 1;
      displayedName.set({ text: name, write });
      return () => {
        // A newer write owns the value, even one that wrote the same name.
        if (displayedName().write !== write) return;
        displayedName.set(previous);
      };
    },
  });

  return (
    <button onClick={() => saveName.execute('Grace')}>
      {displayedName().text}
    </button>
  );
}
```

When writes overlap, each execution owns its rollback: another write's success
never discards it. A failed write's rollback waits while a write started after
it is still pending, and failed writes roll back newest first. If several
writes change the same local value, guard the rollback, as above, or use
separate state per write, so an older failure cannot replace a newer successful
value. Comparing the current value with the written one is not enough when two
writes wrote the same value.

Where a throwing rollback surfaces depends on what ran it. A write's own failure
rejects its `execute()` with an `AggregateError`, and so does the failure of a
newer write that the rollback was waiting for. `abort()` and `reset()` throw
one. If a newer write's success ran it, that write still succeeds and the error
is reported with `reportError()`.

Cancellation is best effort for the remote write: if an
action ignores its aborted signal and later succeeds, its affected queries
are still invalidated.

Give mutations used in component tests a stable `key`. A runtime-scoped test
registry can then replace the normal mutation cell without mocking the feature
module:

```tsx
import {
  createMutationTestRegistry,
  mutationState,
} from '@askrjs/askr/testing';

const mutations = createMutationTestRegistry();
const save = mutationState<{ id: string }, boolean>();
mutations.set('user/save', save);

const pending = save.execute({ id: '123' });
save.succeed(true);
await pending;

mutations.clear();
```

Fixtures expose `setPending()`, `succeed(result)`, `fail(error)`, `abort()`,
and `reset()` for deterministic state changes. Registry `delete()` and
`clear()` reset removed mutations. Each registry creates an isolated data
runtime by default. Pass that runtime as `dataRuntime` to `renderRoute()`, or to plain
`render()` calls when the component does not need a router:

```tsx
const queries = createQueryTestRegistry();
queries.set('user:123', mockQuery({ name: 'Ada' }));

const rendered = render(AccountSummary, {
  dataRuntime: queries.runtime,
});
```

Pass an existing runtime to `createQueryTestRegistry(runtime)` or
`createMutationTestRegistry(runtime)` when one test needs both fixture kinds.
Test override maps live inside that runtime and are managed through the
registries; the public `DataRuntime` object exposes only `queryCache` and
`queryData`.

Each render owns its injected runtime for initial rendering, reactive work,
delegated events, and cleanup. Omitting `dataRuntime` preserves the default
runtime behavior.

Each mutation execution owns an `AbortController`. Starting another write keeps
earlier writes running; the latest execution controls the visible mutation state,
and every successful write invalidates its affected queries. `abort()` cancels
all pending executions, including older ones after the latest has settled.
`reset()` cancels pending executions and clears mutation state back to idle.
`status` narrows `pending`, `result`, and `error`. Nullish thrown values
are normalized before they reach `error`, so `status === 'error'` always carries a non-null
error value.

### Layering

Keep the app structure explicit:

component -> query / mutation -> service -> adapter

Queries and mutations call services only. Services unwrap transport responses and map backend
snake_case into application-level camelCase models. Adapters should remain raw transport clients.

## Reactive utilities

### on()

Listen to an event source:

```ts
import { on } from '@askrjs/askr/resources';

const handleFocus = () => {
  // respond to the focus event
};

on(() => window, 'focus', handleFocus);
```

`on()` registers the listener during mount and removes it during cleanup. Rerenders keep
one listener attached and update it to call the latest handler; changing the target or
event moves the listener after the committed render.

### timer()

Run work on an interval:

```ts
import { invalidate } from '@askrjs/askr/data';
import { documentVisible, routeActive, timer } from '@askrjs/askr/resources';

function DashboardPage() {
  timer(30000, () => invalidate('dashboard:'), {
    when: [routeActive(['/', '/admin']), documentVisible()],
  });

  return <main>Dashboard</main>;
}
```

`timer()` starts on mount and clears the interval during cleanup. Put it in the route or layout
that owns the work; optional `when` checks let you skip ticks when the route is inactive,
the document is hidden, or another app condition is false. Rerenders keep the latest callback
and checks; the interval is recreated only when `intervalMs` changes.

## Scope

Share values across a component tree without prop-drilling.

```tsx
import { defineScope, readScope } from '@askrjs/askr';

const ThemeScope = defineScope<'light' | 'dark'>('light');

function Panel() {
  const theme = readScope(ThemeScope);
  return <div>{theme}</div>;
}

function App() {
  return (
    <ThemeScope value="dark">
      <Panel />
    </ThemeScope>
  );
}
```

## See also

- [State guide](../guides/state.md)
- [Resources guide](../guides/resources.md)
- [API reference](../reference/api.md)
- [Conventions](../reference/conventions.md)
