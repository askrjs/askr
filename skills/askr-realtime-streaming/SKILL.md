---
name: askr-realtime-streaming
description: "Implement Askr stream() consumers for SSE, WebSockets or async iterables. Use for retained snapshots, duplicate events, cursor gaps, reconnect and disposal. Agent approvals and run policy are application concerns."
license: Apache-2.0
---

# Askr live streams

Determine whether each item is a complete snapshot or one change. Askr's
`stream` exposes the latest yield. For deltas, first reduce events into a
bounded snapshot in the adapter. For shared query data, consider invalidating
the affected scope instead of maintaining a second copy.

## Bad

Show `live.value?.count || "—"` under the selected feed. A real zero
disappears. Switching from feed A to B can label A's retained count as
B's while the new connection starts.

## Good

Match the snapshot to the selected feed before displaying it. Use `??`
to keep zero visible and label a stale count as the last known value.

```tsx
import { stream } from "@askrjs/askr/resources";

type Snapshot = { feed: string; count: number };
type Connect = (feed: string, signal: AbortSignal) => AsyncIterable<Snapshot>;

export function LiveCount({ feed, connect }: { feed: string; connect: Connect }) {
  const live = stream(() => feed, (key, { signal }) => connect(key, signal));
  const item = live.value?.feed === feed ? live.value : null;
  return (
    <section aria-label="Live count">
      <output>{item?.count ?? "—"}</output>
      <span>{live.status}{item && live.stale ? " (last known)" : ""}</span>
      {live.status === "error" || live.status === "closed"
        ? <button type="button" onClick={() => live.restart()}>Reconnect</button>
        : null}
    </section>
  );
}
```

Start the connection inside the source. It runs after client commit.
Changing only the callback does not reconnect. Include the audience and
subscription in the source identity or explicit `deps`. Close underlying
transport and cancel waits when aborted. Release adapter resources in
`finally`. `close()` stays closed until `restart()`. Completion and errors
do not implement a retry policy.

## Make resume explicit

1. Store the last **applied** cursor per subscription. Use the protocol's
   ordering rules. Opaque resume tokens are not sortable integers.
2. Ignore duplicate event IDs within the replay window. If continuity is
   lost, mark the view stale and load a snapshot with its matching cursor
   before resuming. Do not append replay to an uncertain baseline.
3. Bound buffered events and rendered history. Coalesce replaceable snapshots.
   For ordered deltas, overflow needs recovery. Use one retry owner with
   capped backoff, interruptible by navigation or a manual stop.

Exercise duplicate delivery, a gap, disconnect before the first value,
a retained zero, and late yields from a replaced connection. Verify
exactly one live subscription after remount.
