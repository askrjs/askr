---
name: askr-query-mutation
description: "Coordinate Askr shared reads and client writes with defineQuery, queryScope, createQuery and createMutation. Use for stale sibling views, cache isolation, invalidation and delayed read models."
license: Apache-2.0
---

# Askr queries and mutations

Write down the readers that must agree after a write. Separate detail,
filtered lists and counts. Include every dimension that changes the answer
in its key, including the public audience identifier. Keep tokens out of
keys. Share a definition across readers of the same key in a data runtime.

## Bad

Two accounts each have project 42. With `key: ({ id }) => "project:" + id`,
both records share a cache entry in the same runtime. After a rename,
refreshing only the detail view also leaves the old name in filtered lists.

## Good

Include the account in every project key. After a rename, invalidate the
changed detail and all lists for that account. A rename can change which
lists contain the project.

```ts
import { createMutation, createQuery, defineQuery, queryScope } from "@askrjs/askr/data";

type Identity = { account: string; id: string };
type Project = Identity & { name: string };
type Api = {
  get(input: Identity, signal: AbortSignal): Promise<Project>;
  save(input: Project, signal: AbortSignal): Promise<Project>;
};

export function projectModel(api: Api) {
  const scope = queryScope("projects");
  const detail = defineQuery<Identity, Project>({
    key: ({ account, id }) => scope.key(account, "detail", id),
    fetch: (input, { signal }) => api.get(input, signal),
  });
  return {
    detail,
    read: (input: Identity) => createQuery(detail, input),
    editor: () => createMutation<Project, Project>({
      action: (input, { signal }) => api.save(input, signal),
      affects: ({ account, id }) => [
        scope.prefix(account, "detail", id),
        scope.prefix(account, "list"),
      ],
      afterSuccess: "invalidate",
    }),
  };
}
```

Create the model once for its adapter lifetime. Its list readers must use
the same scope with keys like `scope.key(account, "list", filters)`.
Build invalidation prefixes with `scope.prefix` so they match the encoded
key segments. A raw string like `"projects"` cannot match these keys.
Call `read` and `editor` unconditionally in the component. Execute the
mutation in the submit handler, handle its rejected promise and render
`pending` and `error`. An adapter returning an HTTP failure as a fulfilled
value must convert it to a rejection before mutation success runs.

- Reuse the definition for route `preload` via `data.prefetch(detail, input)`.
  Give concurrent server requests isolated runtimes. For a changing set
  of keys use keyed children or `createQueryCollection` rather than a loop
  that changes the number of positional calls.
- For optimistic edits, return a synchronous rollback from `optimistic`.
  Exercise overlapping edits. Cancelling a client call does not reverse
  an accepted server write.
- If reads can lag, compare a server-provided revision with the expected
  revision for that record in `isConsistent`. A false result can expose
  the returned data as stale. Request another attempt via `reconcile`
  only while useful. Offer retry when attempts stop. Without a comparable
  revision, describe the refresh without claiming convergence.

Check two readers of the same ID, another account with that ID, and a
filtered list. A successful write should refresh the intended readers.
A rejected write should preserve the draft. Verify a late older response
cannot mark a newer edit confirmed.
