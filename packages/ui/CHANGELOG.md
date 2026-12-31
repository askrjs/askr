# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.9.2] - 2026-12-31

- Align the package version with the coordinated Askr release.

## [0.9.1] - 2026-12-27

- Align the package version with the coordinated Askr release.

## [0.9.0] - 2026-12-24

### Changed

- A `DebouncedInput` with a `value` keeps what is typed until that `value`
  changes. It could previously lose the text when something else rerendered
  before the value had settled. Resetting its form drops the typed text and shows
  the `value`.
- **Breaking:** a `MenubarSubContent` opens beside its trigger, to the right, or
  to the left in right-to-left text, instead of below it over the rest of the
  parent menu. Pass `side="bottom"` to keep the old placement.
- **Breaking:** `VirtualTable` calls `onRowClick` when `Enter` is pressed on the selected
  row. The event is now `MouseEvent | KeyboardEvent`: widen the type of a
  handler that declares `MouseEvent`, and check the event before reading
  pointer fields.

### Fixed

- Inside a shadow root, a press inside a dialog, popover or other overlay no
  longer counts as outside it and closes it, and a press on the trigger of an
  open menu or select closes it.
- A `Slider` whose `max` is not on the step grid stops at the last step below
  it, as a native range input does.
- Menus, selects, accordions, radio groups and toggle groups no longer keep
  memory for each `id` after they are removed.
- `ArrowUp` on the trigger of a closed `Dropdown` opens it on the last item
  instead of the first.
- All four arrow keys move through a `RadioGroup` in either orientation, as with
  native radio buttons.
- Arrow keys pressed in another control inside a `RadioGroup`, such as a text
  input, stay with that control instead of changing the selection.
- A controlled `HoverCard` calls `onOpenChange(true)` once when its trigger
  takes focus, instead of twice.
- More than 50 toasts added in one update all show, instead of stopping at 50
  with a `MAX_FLUSH_DEPTH` error.
- `RadioGroup` arrows follow `dir` set on the group itself.
- Form controls inside a shadow root now reset with their form.
- Closing a dialog opened from a `Dropdown` or `Menubar` item returns focus to the
  menu's trigger instead of dropping it on the page.
- Menus and overlays inside a shadow root return focus to the element that had it,
  such as a submenu trigger.
- `RadioGroup` arrows move from the focused radio, so a parent that refuses or
  delays a selection no longer traps them next to the selected one.
- A required `Switch` that is off now shows the browser's message when its form
  is submitted, instead of blocking silently. Its submission input, invisible
  rather than `hidden` once mounted, holds the focus and answers as the switch
  until a key is pressed, which the switch then receives. The switch gets
  `data-focus-visible` for that time, so style that beside `:focus-visible`.
  A required `Switch` also has `aria-required`. For that time the switch is
  `aria-hidden`, leaving assistive technology the one switch, and the fallback
  ring sits in a cascade layer, so any ring of the page's replaces it. Clicking
  the label of a `span` switch leaves the focus on the switch.
- A form that cancels its reset no longer resets `Checkbox`, `Switch`,
  `RadioGroup`, `Select` or `Slider`.
- A `Tooltip` stays open while the pointer is on its content, and while its
  trigger has keyboard focus. It now closes 100 ms after the pointer leaves.
- `Escape` that cancels an input method composition no longer closes a dialog,
  popover or other overlay.
- `HoverCard` no longer keeps memory for each of its renders.
- In an open `Menubar` menu, the horizontal arrows move to the adjacent menu.
- Moving the pointer diagonally into a `Menubar` submenu no longer switches to
  another submenu on the way, and resting on a sibling item closes it and focuses
  that item.
- Removing the focused item of a `Menu`, `Dropdown` or `Menubar` menu moves focus
  to the next item instead of dropping it on the page. When a virtualized row is
  only scrolled out of view, the menu takes the focus instead, and the next
  arrow key goes on from that row.
- Closing an overlay from code no longer moves focus to its trigger when focus is
  elsewhere on the page.
- A dialog with nothing focusable now focuses its `role="dialog"` element, so
  that it is announced, instead of a wrapper outside it.
- `HoverCard` content inside a modal dialog can be reached with the keyboard when
  an `OverlayHost` renders it outside the dialog.
- A `<summary>` is focusable, so it can be reached with `Tab` inside a modal
  dialog, and nothing inside a closed `<details>` is.
- Opening a dialog and pressing `Tab` in it no longer computes the style of every
  element it contains.
- A controlled `Collapsible` that opens after the user has moved on no longer
  pulls focus back to its trigger.
- A `Slider` thumb keeps focus after a mouse press on it or on the track, so the
  arrow keys work afterwards.
- `VirtualList` no longer requests a frame forever when the position asked for
  cannot be reached, as with fractional row heights, a viewport that grows or a
  hidden list. It settles on the nearest position, and a hidden list scrolls
  once it is shown.
- `apiRef.setFollowBottom` on `VirtualList` now holds until the `followBottom`
  prop changes, instead of being undone by the next render.
- `VirtualList`, `VirtualTable`, `Slider`, `Progress`, `ProgressCircle` and
  `ScrollArea` apply their layout styles inside a shadow root or another
  document.
- `ScrollAreaThumb` can be dragged, and a press beside it scrolls a page. The
  scrollbar now sets `--ak-scroll-area-thumb-size` and
  `--ak-scroll-area-position` to size and place the thumb.
- `VirtualTable` keyboard selection scrolls a partly visible row fully into
  view, and the grid announces the selected row with
  `aria-activedescendant`. Rows now have an `id`.
- Keyboard navigation reaches items outside the mounted window of a
  `VirtualList` with `getRowHeight`.
- A controlled `Dropdown` that refuses to open on `ArrowUp` no longer focuses its last item when it is later opened another way. An `onOpenChange` that opens it later, after an `await` or a timer, now focuses the first item.
- Show one `Tooltip` at a time. One opened by focus stayed open beside one opened by the pointer. A tooltip that opens, also from code or from a late `onOpenChange`, now closes the others and calls `onOpenChange(false)` on controlled ones; `Tooltip` content may still hold another tooltip.
- Drop the `aria-controls` of a trigger when `asChild` content renders nothing, instead of naming an element that does not exist. This covers `Accordion`, `Collapsible`, `Dialog`, `Popover`, `HoverCard`, `Dropdown`, `Menubar` and `Select`. Server-rendered markup still carries the attribute until the page starts.
- Treat a `Toast` mounted with an `id` already in use as an update of that toast: its duration starts over, and it is shown again if the earlier one was dismissed, where it stayed hidden. The `Toast` mounted last keeps the row when an older one renders, and unmounting it gives the row back to one still declared and not dismissed.
- Show a required `Switch` to assistive technology again as soon as a move in the document takes the focus from its submission input. In Firefox and WebKit it stayed `aria-hidden` until the switch was focused.
- A `Slider` shows its focus ring from the first key after a press, which Chromium and Firefox did not. The thumb carries `data-focus-visible` until the next press or blur.

## [0.8.0] - 2026-12-23

### Fixed

- A server-rendered `Tooltip`, `Popover`, `HoverCard`, `Dropdown` or `Select`
  that is open by default hydrates with markup verification on when positioning
  moves it to another side. `data-side` takes the resolved side a microtask
  after positioning, still before the next paint.
- `Home` and `End` now move to the first and last enabled item in `Select`,
  `Dropdown` and `Menubar`, on menubar triggers and in menus and submenus.
  `Menu` leaves both keys to a text field in its content and to the browser
  when `Ctrl`, `Alt` or `Meta` is held, and reaches the ends of a virtualized
  list rather than of its mounted rows.
- An `AvatarImage` that loaded or failed before hydration now shows that result
  and calls `onLoadingStatusChange`, which is no longer repeated when the avatar
  re-renders. A `loading="lazy"` avatar loads when it nears the viewport instead
  of staying on the fallback, and an image with only `srcset` is no longer
  reported as an error.
- Server-rendered pages with a `Select` or `Dropdown` hydrate with markup
  verification on, inside a shadow root as well. `aria-controls` on the triggers of `Select`, `Dropdown`,
  `Popover`, `HoverCard`, `Dialog`, `AlertDialog`, `Menubar`, `Collapsible` and
  `Accordion` is now present only while the content is rendered, including
  force-mounted content, so it never names a missing element. Code that read it
  from a closed trigger to find the content ID now gets nothing. With `asChild`,
  a component used as the trigger receives this `aria-controls` as a getter
  function, which it must pass to its element.
- Keep the timer of a `debounceEvent`, `throttleEvent` or `rafEvent` handler
  created during a render when it is passed as `onInput` to `DebouncedInput` or
  `onScroll` to `VirtualList` or `VirtualTable` without `asChild`. It previously
  restarted on every rerender. This needs the matching `@askrjs/askr` release.
- Without `asChild`, `onScroll` of `VirtualList` and `VirtualTable` is now an
  ordinary event handler of the viewport element: its state writes apply together
  after it returns, `this` is the element, and an error it throws is reported
  like any handler error. It now runs after the rows were updated, so it sees the
  new rows in the DOM.
- Pressing an open `Menubar` trigger closes its menu instead of closing and
  reopening it. A click or tap that follows pointing at a trigger or submenu
  trigger, which opens its menu, leaves that menu open. A press that closes a
  menu or submenu leaves focus on its trigger.
- Arrow keys, Home, End and typeahead follow the order on the page in menus,
  dropdowns, selects, menubars, accordions, radio groups and toggle groups when
  items are wrapped in other elements, added, removed or reordered. Wrapping an
  item no longer makes items unreachable or gives two of them the same ID.
  Radios and other form controls disabled by a `<fieldset>` are skipped.
- A `Toast` with element children or inline handlers no longer re-renders without
  end when a component inside `ToastHost` renders it. Adding, updating or removing
  a toast no longer re-renders the rest of the host's subtree, and an expiring
  toast calls the latest `onOpenChange`.

## [0.7.0] - 2026-12-12

### Breaking changes

- Require Node.js 26 or later.

### Fixed

- Require Askr `^0.5.2 || ^0.7.0` so virtual lists can import `unwrap` and
  deferred children retain their parent component's context during server rendering.
- Keep keyboard navigation, tab stops and generated IDs in sync when keyed items change. Skip disabled button hosts in composed controls.
- Show current Select labels for `For` options while closed, match the first option with typeahead, and focus the selected option when opened.
- Block background actions during modal clicks, toggle dialogs once per trigger press, and keep radio groups in separate forms independently tabbable.
- Keep Switch labels and form submissions synchronized, preserve controlled mixed checkboxes, and ignore secondary slider presses during a drag.
- Cancel debounced input callbacks on unmount and restart toast expiration after reopening.
- Stop idle virtual lists from rescanning every row and keep virtual row counts, keys and selection current after store edits.
- Dispose server-rendered sliders without accessing a browser window.

## [0.5.1] - 2026-11-28

### Fixed

- Include partially visible virtual rows and preserve scroll intent and pointer identity.

## [0.5.0] - 2026-10-10

### Breaking

- Retire 27 accessibility metadata constants and 26 metadata type aliases from
  root and owning family barrels (106 name/path pairs). All 36 export keys,
  component functions, and component input types remain. See the complete
  [migration list](./docs/migration-0.5.0.md) and [API review](./docs/0.5.0-public-api.md).

### Internal

- Qualify all retained and retired installed names under actual TypeScript 6 and
  7, exact ESM/native require family identities, recursive export targets, and private paths.
- Add native browser assertions for controlled mode transitions, nested portal
  close orders, removed overlay triggers, and dynamic Select collection recovery.
  Pause browser time in the two controlled Toast focus tests so their 1000ms
  expiry does not race setup; timer behavior remains separately tested.
- Correct Tier 1–3 benchmark workloads to render through an owning SSR context
  or mount real DOM for activation and cleanup. Fail on callback errors instead
  of reporting empty measurements; these corrected workloads establish samples
  and make no performance improvement claim.
- Update compatible development-only Vite Plus, formatter, worker, and source-map
  lock resolutions; add the TypeScript 6 development compiler. Runtime and peer
  dependency ranges remain unchanged.

### Fixed

- Preserve outside focus when a pending composite item ref commits during a
  Firefox blur event. Complete the focus transition before restoring the item,
  and cancel its pending claim when another element owns focus, including
  removal of the previously focused Select option.
- Keep checkable interaction declarations portable through Core's public
  pressable result type.
- Keep type-check build metadata outside the published package contents.
- Position portaled overlays in the content's CSS coordinate space under root,
  nested and content-only zoom, including constrained sizes and Select widths.
- Restore Dialog focus to its trigger after closing when no explicit target is
  supplied, including WebKit pointer activation; explicit targets remain supported.

- Route both `import` and native Node 24 `require` conditions through the same
  canonical ESM files and declarations. This fixes the duplicate CommonJS build's
  failure on the ESM-only Core peer and preserves one component/runtime identity.
  All 36 package keys and supported CommonJS calls remain.

- Select restores owned focus after a focused dynamic option is removed,
  preserving value and callbacks, disabled filtering, and intentional external
  focus. Empty collections fall back to the owned focusable content/scope host;
  closed and unmounted owners cancel pending repair.

- Dropdown and Select close on a native pointer press/click of their open
  trigger and clear automatic `aria-controls` when content unmounts.
- Persistent dismissable layers and trapped focus scopes follow activation
  order, preserving nested scope priority and leaving lower modals inactive.
- Overlay roots publish stack activation and backdrop styles after commit,
  so rejected renders cannot consume open order or replace live backdrop CSS.
- FocusScope, persistent overlay focus, Tooltip, and HoverCard focus restoration
  use the attached node's owner document and window, including iframe hosts.
- Tooltip retains focus-listener bookkeeping and registers one lifetime cleanup;
  DebouncedInput owns one cancellable timer across delay changes.
- VirtualList adopts actual scroll writes without retaining stale targets and
  preserves newer scroll/follow state when child refs run before parent commit.
- RadioGroup form reset restores the selected or first enabled roving tab stop,
  including groups whose default value has no selected item.

- Closed `forceMount` Dropdown, Select, and Menubar content no longer takes
  focus or intercepts Escape and outside presses meant for an open layer
  beneath it.
- `Slider` ends an active drag when it becomes disabled, so re-enabling it
  before the pointer is released no longer resumes the drag.
- `AvatarImage` publishes its source after commit, so a rejected render cannot
  skip the loading reset on the next accepted source change.

### Development

- First-party development workflows use Vite+; specialized compiler, runtime,
  browser, and package checks remain part of validation.

## [0.4.3] - 2026-10-01

No public component, prop, export, or compatible peer-range changes. No
deprecations. Upgrade `@askrjs/askr` to 0.4.2 for complete server-rendered
associations across wrapped parts, later siblings, and portals.

### Internal

- Update Playwright to 1.63.0. Its bundled WebKit completes long native test
  runs while the macOS display is asleep; the previous browser could stop
  issuing navigation requests after roughly 64 pages.
- Local Playwright runs start the browser harness on a free port instead of a
  fixed 4318, so parallel runs in different worktrees no longer reuse each
  other's harness and test the wrong checkout. Reusing a running harness is
  opt-in with `PW_REUSE_SERVER=1`, and a reused harness that serves another
  checkout is refused before any test runs. `ASKR_TEST_PORT` pins the port.
  CI still uses port 4318 and never reuses a server.
- Browser tests wait for the harness document and its exposed API, without
  waiting for the page's later `load` event, which can stall in long WebKit runs.
- Give the complete browser matrix more time on cross-platform CI runners after
  the expanded public component suite and browser setup.
- Restore the archived Input behavior, accessibility, and determinism cases to
  the native browser suite, and retain targeted failed-update and identity
  regressions in the package's default test gates.

### Fixed

- `VirtualList` and `VirtualTable` discard stale queued viewport setup when
  refs are replaced immediately after mount, and release their resize observer
  once on teardown.
- `Tooltip` sends one controlled open request per focus cycle, including focus
  transitions within a composed trigger, preserves focus when a trigger is
  replaced, and releases that adoption when focus moves elsewhere.
- Composite keyboard and pointer handlers honor caller and ancestor
  cancellation before moving focus, selecting items, changing values, or
  opening content. Supported caller handlers run before internal defaults.
- `RadioGroup` navigates from an empty value; Accordion and menu-family focus
  navigation use actual registered item positions, including virtual bounds
  and disabled items.
- `Select` retains the committed text of a wrapped selected item while closed.
  `SelectGroup` associates its own surviving label through wrappers and caught
  errors, preserving caller ARIA and nested group ownership.
- Dialog, AlertDialog, Popover, HoverCard, Tooltip, Dropdown, Select, and Menubar
  use actual custom and reactive part IDs for automatic ARIA associations.
  Caller attributes remain authoritative. Server rendering resolves forward
  references once and drops registrations from failed subtrees.
- Closed force-mounted overlays retain their DOM without stealing focus or
  intercepting dismissal of active layers. Persistent Dialog and Popover
  content follows open/close focus transitions.
- `FocusScope` permits native Tab exit when neither looping nor trapping, and
  respects cancelled keyboard events.
- Dismissable layers retain committed callbacks across rejected updates and
  host replacement, and maintain independent stacks in each owner document.
  AlertDialog and HoverCard request one close for one Escape event.
- Disabled composed HoverCard and Tooltip triggers do not open on focus.
  HoverCard avoids browser listeners during server rendering and retains its
  committed close delay after a rejected update.
- Debounced input, form reset, Slider, and ToggleGroup retain committed
  callbacks, timing, geometry, and selection after rejected updates. Slider
  cancels an active drag when disabled and handles pointer cancellation.
- Progress, ProgressCircle, Menubar, VirtualList, and VirtualTable publish
  dynamic browser styles after commit; abandoned updates do not leave CSS.
- Virtual components retain accepted key caches, geometry, callbacks, and
  scroll anchors after rejected renders. Ref and API bindings publish on
  attachment and clear on replacement or teardown; stale programmatic scroll
  notifications do not cancel a newer anchor.
- Avatar resets fallback state when its image changes. Toast preserves reactive
  ARIA, stack order, and composed viewport semantics; ScrollArea preserves RTL
  accessibility and cancelled scrollbar interactions.

## [0.4.2] - 2026-09-30

### Fixed

- `npm run pack:check` reads both `npm pack --json` shapes, the array printed
  by npm 11 and earlier and the object keyed by package name printed by npm 12,
  and fails with a clear message on any other output instead of
  `Cannot read properties of undefined (reading 'files')`. A test now covers
  both shapes (#129).
- `SliderTrack` without `asChild` registers its internal track ref again, so
  pressing the track and dragging the thumb change the value (#136). This was
  the known issue listed for 0.4.0: since #132 the native branch replaced the
  composed ref with only the caller's `ref`.
- An open `Toast` that uses `ToastHost`'s default duration is re-timed when
  that `duration` prop changes (#144). `ToastHost` passed the same mutated
  context object on every render, so open toasts were not re-rendered and kept
  their old auto-dismiss timeout. Toasts added after the change, and toasts
  with their own `duration`, were not affected. A hovered or focused toast
  stays paused through the change and uses the new duration once it resumes.
- A portalled Select reads the current open state when an application
  `OverlayHost` renders its content outside the Select tree.
- `VirtualTable` uses the browser's table-top scroll coordinate with its sticky
  header, keeping the terminal row reachable through `scrollToBottom()` and
  keeping the rendered window aligned with native scrolling.
- `VirtualList` keeps a pending anchor or follow-bottom position when an older
  programmatic scroll event arrives after a newer data update.
- `Tooltip` bounds a controlled open request caused by native focus. When an
  owner keeps it closed, trigger focus adoption no longer emits repeated
  `onOpenChange(true)` callbacks during the same focus turn.
- `SliderThumb`, `SliderTrack`, and `SliderRange` update `aria-valuenow` and
  `data-percentage` when the value changes (#136). `Slider` passed the same
  mutated context object to its parts on every render, so they were not
  re-rendered and kept the initial value. The hidden input and
  `--ak-slider-percentage` were not affected.
- `DebouncedInput` creates its debounced emitter once per mount instead of on
  every render. Before, each re-render (for example a controlled `value`
  updated from `onInput`) started a new debounce timer without cancelling the
  previous one, so a settled value could be emitted once per render, or early,
  and pending calls used the `onDebouncedInput` and `debounceMs` from an older
  render. Now a pending value is emitted once to the latest
  `onDebouncedInput`, is re-timed when `debounceMs` changes (or emitted at once
  when it drops to `0`), is dropped when `onDebouncedInput` is removed, and is
  cancelled on unmount (#126).

## [0.4.0] - 2026-09-28

Upgrade `@askrjs/askr` to 0.4 at the same time. `@askrjs/ui` 0.3 does not work
with `@askrjs/askr` 0.4: it imports `For` from the `@askrjs/askr` root, which
0.4 no longer exports, and its declarations need the global `JSX` namespace
that 0.4 removed. There are no component, prop, or export changes, and no
deprecations.

### Changed

- **Breaking:** the `@askrjs/askr` peer range (and the `@askrjs/askr` and
  `@askrjs/vite` dev dependencies) moves to `>=0.4.0 <0.5.0`. `OverlayHost`
  and the toast components import `For` from `@askrjs/askr/control`, its only
  import path in `@askrjs/askr` 0.4 (#131).
  Migration: upgrade `@askrjs/askr` to 0.4 together with this package and
  follow its 0.4.0 changelog.
- **Breaking (types):** the published declarations import `JSX` from
  `@askrjs/askr/jsx-runtime` instead of reading the global `JSX` namespace
  (#132). `@askrjs/askr` 0.3 declared that global; 0.4 scopes its JSX types to
  the `jsxImportSource` runtime modules, so 0.3 declarations fail against it
  with `Cannot find namespace 'JSX'`. Component return types and every prop
  type built on `JSX.IntrinsicElements[...]` now resolve through
  `@askrjs/askr/jsx-runtime`, so they follow `@askrjs/askr` 0.4's intrinsic
  element types (for example, element-specific `ref` types).
  Migration: none beyond upgrading `@askrjs/askr`. Any new type errors in your
  own props come from `@askrjs/askr` 0.4's intrinsic typing changes; see its
  changelog. In your own code, import `type JSX` from
  `@askrjs/askr/jsx-runtime` instead of using the global.

### Known issues

- `SliderTrack` without `asChild` loses its internal track ref, whether or not
  you pass a `ref` (#136). Pressing on the track and dragging the thumb no
  longer change the value. Keyboard input still works, and
  `SliderTrack asChild` avoids the problem. It comes from #132, which passes
  each native element's `ref` explicitly so it typechecks against
  `@askrjs/askr` 0.4's element-specific refs; every other component's runtime
  ref behavior is unchanged.

## [0.3.0] - 2026-09-11

### Changed

- Move the `@askrjs/askr` peer range and the `@askrjs/vite` dependency to
  `>=0.3.0 <0.4.0` for the coordinated 0.3.0 release. No component API changes.

## [0.2.4] - 2026-08-28

### Added

- Add opt-in variable row heights to `VirtualList` while preserving the fixed
  row path and keyed scroll anchoring.

### Fixed

- Let nested portalled overlays own focus without escaping their parent modal,
  and restore focus to their persistent trigger on close.
- Restore dialog and select focus across triggerless and resized overlay
  transitions.
- Move composite focus when a current Dropdown or Select item becomes disabled
  during a prop-only rerender.
- Mount shared overlay portals through an explicit application `OverlayHost` so
  content escapes transformed and overflow-clipped product surfaces.

## [0.2.3] - 2026-08-25

### Fixed

- Harden shared focus, overlay, menu, dialog, form, virtualization, and
  composite component lifecycles and accessibility behavior.
- Add regression coverage for RTL composites and virtualized component
  behavior.

## [0.2.2] - 2026-08-23

### Added

- Mark the actual final dataset row rendered by `VirtualTable` with
  `data-terminal-row="true"` so virtualized themes can distinguish it from the
  moving end of the mounted window.
- Document complete Dialog and AlertDialog overlay composition and theme
  ownership contracts.

### Fixed

- Harden `VirtualTable` sizing, native scrolling, row measurement, dataset
  replacement, accessibility metadata, and terminal-row behavior.
- Complete Dialog and AlertDialog overlay defaults while preserving explicit
  consumer overrides.

### Security

- Refresh the transitive Nano ID lockfile resolution to address the current
  audit advisory.

### Changed

- Refresh eligible AskrJS and development-tool dependency ranges with
  `askr update`.

## [0.2.1] - 2026-08-22

### Fixed

- Remove component-authored inline layout styles while preserving virtual-list
  and virtual-table behavior across CSP, SSR, and dynamic stylesheet lifecycles.
- Correct AlertDialog and menubar accessibility semantics.

## [0.2.0] - 2026-08-16

### Changed

- Establish the coordinated AskrJS 0.2 compatibility baseline and peer ranges.

[Unreleased]: https://github.com/askrjs/askr-ui/compare/v0.4.2...HEAD
[0.4.2]: https://github.com/askrjs/askr-ui/compare/v0.4.0...v0.4.2
[0.4.0]: https://github.com/askrjs/askr-ui/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/askrjs/askr-ui/compare/v0.2.4...v0.3.0
[0.2.4]: https://github.com/askrjs/askr-ui/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/askrjs/askr-ui/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/askrjs/askr-ui/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/askrjs/askr-ui/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/askrjs/askr-ui/compare/v0.0.33...v0.2.0
