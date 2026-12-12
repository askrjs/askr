---
name: askr-api-integration
description: "Connect Askr features to an HTTP contract with @askrjs/fetch or an OpenAPI-generated client. Use for codecs, typed failure results, transport cancellation and DTO mapping."
license: Apache-2.0
---

# Askr API integration

Find the authoritative API and a nearby adapter. If the project generates
clients, change the upstream contract, regenerate with its existing command,
and run the same `askr generate` inputs with `--check` to detect drift.
Keep hand-written mapping outside the generated tree. An OpenAPI
`x-adapter-group` selects a group file independently of documentation tags.

## Bad

Wrap `await client.project(...)` in a `try` block and return “missing”
from `catch`. A declared 404 resolves to a failure result, so the catch
never handles it. A thrown programming error can now look like a missing
project instead.

## Good

Check `result.ok` first. Translate only an HTTP 404 into the expected
missing state. Keep other failures distinguishable so the caller can
decide whether to retry.

```ts
import { createClient, defineApi, get, json } from "@askrjs/fetch";
import { schema } from "@askrjs/schema";

const api = defineApi({
  project: get("/projects/{id}")
    .params<{ id: string }>()
    .returns(200, json(schema.object({ id: schema.string(), title: schema.string() })))
    .errors({ 404: json<{ title: string }>() }),
});

export function projectReader(baseUrl: string) {
  const client = createClient(api, { baseUrl });
  return async (id: string, signal: AbortSignal) => {
    const result = await client.project({ params: { id }, signal });
    if (result.ok) return { kind: "found" as const, project: result.data };
    if (result.kind === "http" && result.status === 404) return { kind: "missing" as const };
    throw new Error("Project read failed: " + result.kind, { cause: result.error });
  };
}
```

Use a missing result only when the domain allows it. Preserve the
structured cause for the caller's recovery policy. Use `unwrap` when all
failure cases should throw. Never let a failed HTTP result resolve a
mutation as successful. Type parameters alone do not validate wire data.
Use codecs with validators where malformed data would change decisions.

## Review at the boundary

- Bind the client's base URL once per environment or request. Pass the
  owning loader, query or resource signal through. Keep intentional abort
  distinct from timeout and from malformed success data.
- Decode a body once. Match declared status and content type, including
  empty success. Avoid replaying a consumed streaming body. Retry writes
  only when the contract makes repeated delivery safe.
- Simulate success, an expected domain error, a malformed 200, cancellation
  and transport loss. Verify that the UI can choose an appropriate recovery
  without inspecting raw response text.
