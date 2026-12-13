---
name: askr-agent-execution
description: "Find where an Askr change belongs when the entry point, installed capabilities or failing layer are unclear. Use for initial investigation or recovering from a wrong first pass."
license: Apache-2.0
---

# Working in an unfamiliar Askr app

Trace one real interaction from the user's starting point to the first
unexpected result. Stop opening files once the next decision is clear.

## Bad

A user says “Save succeeds but the list still shows the old name.”
Add a second fetch in the table, a loading flag in the page, and a forced
reload after Save. The reload hides the failure and discards other edits.

## Good

Follow the form to the write and the list to its read. Suppose the action
invalidates `projects`, but the list reads `routeData()` from a loader.
Refreshing the projects query cannot refresh a separate loader entry.
Check the actual loader key and refresh that source, or have both readers
use the shared query if that is the application's intent.

Change a name, return via Back, and check the other edits survived.
If the server still returns the old revision, investigate read freshness
before changing component state.

## Where to look next

- **Wrong page or layout** — follow the registry passed to boot. A file
  in a routes directory alone does not make it reachable.
- **Right page, wrong record** — compare URL params, resource inputs,
  query key and row identity. Find the first one that stops changing.
- **Only the production build fails** — compare browser and server entry
  points, public package exports and the actual CLI invoked by the script.
  A global `askr` can have a different version from the workspace CLI.
- **Only a browser fails** — reproduce pointer, focus and keyboard events
  separately before changing timing or adding retries.

Follow the project's own instructions and scripts. Distinguish observed
behavior from your diagnosis. Recommend the smallest check that would
disprove the diagnosis and report which evidence you actually obtained.
