---
name: askr-error-loading-empty
description: "Design Askr UI for first load, retained results, refresh errors, empty filters, pending writes and projection lag. Use when the displayed message or available action misrepresents the underlying operation."
license: Apache-2.0
---

# Askr async feedback

Start from the actual result type. A resource exposes `value/pending/error`.
A query exposes `data/loading/refreshing/error/consistency/staleReason`.
A mutation has its own `pending/error/result`. Preserve independent states
when one panel can fail while another succeeds.

## Bad

`if (!q.data?.length) return "No matching items"` gives the same answer
before the first response, after a failed request and after a successful
empty search. Only the last case warrants suggesting different filters.

## Good

First match the result to the current user, entity and filters. Discard
a previous audience's result immediately. For this query, `null` means
no result yet and `[]` means a completed search with no matches.

```ts
import type { Query } from "@askrjs/askr/data";

export function listMessage(q: Query<readonly string[]>): string {
  if (q.data === null) return q.error !== null ? "Could not load items" : "Loading…";
  if (q.consistency === "pending-write") return "Updating saved changes…";
  if (q.refreshing) return "Refreshing…";
  if (q.staleReason === "error") return "Refresh failed. Showing earlier results.";
  if (q.staleReason === "inconsistent") return "Waiting for the latest changes.";
  if (q.stale) return "Results may be out of date.";
  return q.data.length === 0 ? "No matching items" : "";
}
```

Render retained rows independently of the message. Allow retry on a
settled failure, clear filters for an empty search, and creation only
when the user can create. A count of zero, an empty string, and false
can be successful data. A query can say `fresh` on initial load.

## Keep recovery local

- Show submit errors beside the form or affected row. Preserve draft,
  selection and focus. Retry a failed read separately from resubmitting
  a write. If a write's outcome is unknown, reconcile before repeating it.
- When a request is accepted for later processing, show the accepted
  state until the service reports completion. Do not fabricate a progress
  percentage or infer freshness from elapsed time.
- Announce meaningful transitions once in a stable status region. Keep
  unrelated controls available during background work.

Run through first failure → retry → empty success → populated success →
refresh failure. Then switch accounts mid-refresh. Confirm the user can
always tell which result is visible and what they can do next.
