---
name: askr-agent-workflows
description: "Build user-facing Askr interfaces for AI runs, tool calls, approvals, cancellation and retry. Use when the product shows a run timeline or asks a human for a decision. Excludes coding-agent setup and WebMCP registration."
license: Apache-2.0
---

# Agent runs in Askr

Treat a run as a server record with a stable ID. The composer can be
empty while a previous run is still active. Use the service's actual
states and transition rules.

## Bad

Set `running.set(false)` when the stream closes and enable Retry. A user
who loses connectivity during a tool call can now start the same work
twice. The UI has confused the connection with the run.

## Good

Keep the last confirmed run state and mark the connection interrupted.
On reconnect, load the authoritative run or resume after the last applied
cursor. If the service reports success while cancellation is in flight,
display success and the actual outcome of the cancel request.

| Owner | What it knows |
| --- | --- |
| Composer `state` | Draft, attachments, selected options |
| Shared `createQuery` keyed by audience and run | Confirmed status, outstanding decision, result and artifacts |
| Feature `stream` | Latest snapshot or ordered updates, connection health |
| Action or mutation | Start, approve, decline, cancel or retry request and its outcome |

Choose one place to apply updates. If the query owns the snapshot, the
stream can trigger targeted refresh. For a timeline, key entries by event
ID, group partial tokens under the message ID, and keep history bounded.
An approval card should identify the operation, target and consequences.
Submit the decision against that specific request ID. When the decision
changes elsewhere, retire the card and reconcile stale submissions.

Verify reload while awaiting approval, duplicate events, cancellation
racing completion, and retry after failure. A retry should link to the
original attempt when the service supports it. Preserve readable partial
output. Announce meaningful state changes without narrating every token.
