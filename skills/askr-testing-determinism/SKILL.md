---
name: askr-testing-determinism
description: "Choose or repair Askr component, route, server and browser tests. Use for flaky timing, stale requests, isolation, cleanup, keyboard behavior and hydration regressions."
license: Apache-2.0
---

# Testing Askr behavior

Name the failure the test must distinguish. Choose the environment that
can observe it. Trigger the transition directly and assert the result a
consumer sees.

## Bad

To check whether a submenu opens on hover, click the trigger, wait half a
second, then check an internal open flag. A browser click first moves the
pointer onto the trigger. Hover can open the submenu and the press can
close it again. A longer delay cannot separate those behaviors.

## Good

In a browser, open the parent menu, hover Share, and wait for its child
menu item to become visible by role. Exercise press-to-close separately
from a known open state. For keyboard behavior start with focus on the
trigger and press the direction key. Verify where focus ends on Escape.

## Pick the right harness

| Behavior | Observable evidence |
| --- | --- |
| Component state | `render(Component)` from `@askrjs/askr/testing` in a DOM environment. Dispatch input, flush scheduled work, assert the visible result, and clean up the handle. |
| Route change | Await `renderRoute({ registry, url })`. Navigate and check the leaf, URL and retained layout state. |
| App HTTP contract | `inject(app, path)` from `@askrjs/testing` on Node. Check native response status, headers and body. For sessions opt into a cookie jar. |
| Native focus, geometry, hydration | Use a browser with the real entry. Check the initial document and the first interaction after adoption. |

The component helper `click` dispatches one click event. It cannot
substitute for a browser pointer sequence. `flush()` drains scheduled
runtime work, not unresolved network promises.

## Control the race

Use separate deferred responses for A and B. Start A, switch to B, resolve
B, then resolve A. Verify B stays visible. Repeat with unmount before
completion and observe cancellation. Use an isolated data runtime per test
where supported. Prefer the project's current runner and nearby fixtures
over a second harness.
