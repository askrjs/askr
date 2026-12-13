---
name: askr-design-system
description: "Set or review reusable design decisions across Askr screens, including information hierarchy, layout density, navigation, responsive behavior and consistent action placement. One broken control belongs with UI composition."
license: Apache-2.0
---

# Askr product design

Start with the user's most frequent decision on each screen. Capture
what must remain visible while they make it. Compare at least two real
states before extracting a shared pattern, for example a long results
list and a first-use screen.

## Bad

A projects page puts Create, Edit and Archive in the header. Each row
repeats all three as primary buttons. After selecting two rows, the user
cannot tell whether Archive affects one project or both.

## Good

Put **Create project** in the collection header. Keep Edit and Archive
beside each project. When two projects are selected, show **Archive 2
projects** in a selection bar. The confirmation names the two projects.
On a narrow screen, move row actions into a menu named for that project
and keep the selection count visible.

## Carry the rule across screens

Inspect neighboring pages, `@askrjs/themes/components`, the installed
layout and shell exports and the app token layer. Reuse supported behavior
from `@askrjs/ui`. Keep a domain composition local until multiple callers
need the same semantics. A wrapper that only renames a button adds a
second API without expressing a product rule.

| Surface | Design decision | Stress case |
| --- | --- | --- |
| Collection | One heading and primary action. Put search and filters beside the results they change. | Hundreds of rows, long localized names, no matches. |
| Editor | Group by decision. Keep save and cancel together with the draft they affect. | Server errors below the fold, keyboard open on mobile. |
| Detail | Keep identity, current status and next action visible before secondary history. | Missing metadata, delayed updates, narrow sidebar. |
| Dashboard | Align units and time windows. Use size and position to distinguish the main metric. | One failed panel beside valid data, negative and zero values. |

Decide what wraps, moves into an overflow menu, scrolls locally, or stays
pinned. Preserve reading and focus order when changing layout. For a
comparison table, retaining a scrollable table may serve the task better
than turning rows into unrelated cards. Prefer a divider or spacing when
another panel would obscure hierarchy.

Compare the same task on narrow and wide screens using real labels,
light and dark themes, focus navigation and zoom. Check the primary
action is reachable and no unexpected page-wide scroll appears.
