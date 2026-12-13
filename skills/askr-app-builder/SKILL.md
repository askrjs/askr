---
name: askr-app-builder
description: "Plan or build a new Askr product or a multi-screen feature spanning routes, data, UI and server behavior. For a single scaffold command or build repair use Askr CLI and Vite."
license: Apache-2.0
---

# Building an Askr application

Pick one end-to-end task the user must be able to finish. Identify who
can do it, how they reach it, what survives reload, and what proves it
worked. Use that task to choose the starter and sequence the work.

## Bad

For a project tracker, generate a dashboard full of demo numbers, build
a generic store and create a component library. A user still cannot
open a bookmarked project, rename it, or recover from a failed save.

## Good

Start with “open a project, rename it, and see the new name in the list.”

1. Put the list and `/projects/{id}` in one registry. Keep navigation in
   the shared layout. Open the detail URL directly before adding more pages.
2. Use the real read contract or a clearly identified fixture behind the
   same adapter. Define what missing, denied and unavailable look like.
3. Keep the draft in the editor. Choose a declared page action for native
   POST support or a client mutation for an existing API. Change one
   record and refresh the affected list and detail reads.
4. Reject a name. The draft stays editable. Save a valid name, navigate
   back and reload. The confirmed value survives both transitions.
5. Add counts, search and charts once they can use the same definitions
   of project identity, permissions and freshness.

## Choose a baseline

Extend the existing app when there is one. For a new app, `askr create spa`
fits a browser client with an external API. Use `startkit` for a richer
product shell, `ssr` for request-rendered pages, `ssg` for known public
build-time pages, and `full-stack` when the app owns pages and API handlers.
Demo sessions and fixtures need an explicit replacement before real use.

For a broad brief, identify the next decision that actually needs input.
A choice between prebuilt public pages and personalized responses changes
the architecture. A component's filename usually follows its neighbors.
