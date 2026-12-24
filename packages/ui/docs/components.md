# Components

Reference for the public `@askrjs/ui` surface.

## Surface model

The package exports a curated root surface and direct component subpaths.
Use the root package for everyday imports and subpaths when you want a single
family with a narrower surface.

```ts
import { Button, Checkbox, Input } from '@askrjs/ui';
import { Dialog, OverlayHost, Popover, Tooltip } from '@askrjs/ui';
import { Dialog } from '@askrjs/ui/dialog';
```

Type names are family-shaped rather than globally uniform. Most families use
`OwnProps`, `Props`, and `AsChildProps` naming. Some host-bound families use a
host-specific suffix when the underlying element is part of the contract.

The source tree follows the same layout: each public family owns its own folder
under `src/components/`, and shared internals stay in
`src/components/_internal/`.

## Conceptual groupings

These are documentation groupings only.

| Group                      | Families                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primitives                 | Button, Checkbox, Input, Label, Form, Toggle, ToggleGroup, RadioGroup, Select, Slider, Switch, Table, Textarea, Progress, ProgressCircle, VisuallyHidden |
| Focus                      | FocusScope, DismissableLayer                                                                                                                             |
| Overlays                   | OverlayHost, Dialog, AlertDialog, Popover, HoverCard, Tooltip, Dropdown, Menu                                                                            |
| Disclosure                 | Accordion, Collapsible                                                                                                                                   |
| Status                     | Progress, ProgressCircle, Toast                                                                                                                          |
| Identity                   | Avatar                                                                                                                                                   |
| Navigation                 | Menubar                                                                                                                                                  |
| Layout and layout-adjacent | Scroll Area                                                                                                                                              |
| Virtualization             | VirtualList, VirtualTable                                                                                                                                |

## Family notes

- AlertDialog is a Dialog specialization for blocking confirmations. Its action
  and cancel parts intentionally alias the same close behavior for
  compatibility. Always render `AlertDialogOverlay` alongside
  `AlertDialogContent` inside the portal.
- `DialogOverlay` and `AlertDialogOverlay` are fully styled out of the box when
  used with `@askrjs/themes/default`: the theme supplies the backdrop token,
  blur, stacking, and fade animation. Standard usage needs no additional CSS.
- `OverlayHost` provides one explicit application-shell outlet for descendant
  overlay portals. Use it when overlays rendered inside clipping or virtualized
  content must escape that layout boundary; standalone roots retain their local
  portal behavior when no host is present.
- Toast is a stacked notification family. `ToastHost` owns the registry,
  `ToastViewport` renders the stack, and `Toast` registers entries rather than
  rendering standalone DOM.
- A `Toast` `id` names one notification in its host. Another `Toast` mounted
  with an `id` in use replaces that toast's content in place and restarts its
  duration, or shows it again if it was dismissed. When it unmounts, the toast
  still declared under the `id` takes its place, unless it had been dismissed. A
  later render of an older `Toast` does not take the toast back. Give each `Toast`
  of a shared `id` its own `key` when one of them is rendered conditionally:
  without it the two swap places as one comes and goes.
- Select uses `SelectItemText` as the text slot used by `SelectItem` for
  labeling and styling.
- `AvatarImage` shows once its image has loaded, including an image that loaded
  or failed before the page hydrated. `onLoadingStatusChange` receives `loaded`
  or `error` once each time the outcome of the current `src` and `srcset`
  changes. A `loading="lazy"` image is fetched when the avatar nears the
  viewport; its host must have a box, which the fallback normally provides.
- `DebouncedInput` wraps `Input` for search and filter surfaces that need a
  settled value callback. Its `onInput` is called from a closure, so create an
  event wrapper for it once; see
  [Event wrappers and rerenders](../../askr/docs/reference/fx.md#event-wrappers-and-rerenders).
- `ToastAction` closes a toast after a custom user action; `ToastClose` is the
  explicit dismiss control.
- `AlertDialogAction` and `AlertDialogCancel` intentionally alias
  `DialogClose` for confirmation-dialog compatibility.
- `VirtualList` is a fixed-height list windowing primitive with stable keys,
  anchor correction, and optional follow-bottom behavior.
- `VirtualTable` is a fixed-height table windowing primitive with a sticky
  head, stable keys, selection, and keyboard navigation.

`followBottom` sets whether a `VirtualList` follows its end.
`apiRef.setFollowBottom` overrides it until the prop changes.

A `ScrollAreaScrollbar` can be dragged by its `ScrollAreaThumb`, and a press
beside the thumb scrolls one page. The thumb is unstyled. Size and place it
with the two custom properties set on the scrollbar:
`--ak-scroll-area-thumb-size`, the visible share of the content as a
percentage, and `--ak-scroll-area-position`, the scroll position from `0` to
`1`. Give the scrollbar `touch-action: none` to drag it by touch.

Virtualized lists and tables, sliders, progress indicators and scroll areas
also work inside a shadow root. Under a Content Security Policy, provide the
nonce with `CspNonceScope` as usual. One that is
moved into a shadow root after mounting is styled when it next renders, as after
a change of its value. A parent's render reaches it only by passing new props or
children, so a progress indicator with neither changing stays unstyled: render
it inside the shadow root instead of moving it there.

## Overlay positioning and sizing

Anchored overlay families (`Popover`, `HoverCard`, `Tooltip`, `Dropdown`,
`Menu`, and `Select`) interpret `align="start"` and `align="end"` as logical
inline edges. The shared positioning engine reads the trigger's computed text
direction, so those alignments mirror in right-to-left layouts when the overlay
is above or below its trigger.

Viewport collision handling chooses and clamps the overlay position. Because
this package is headless, it does not shrink anchored content whose intrinsic
size is larger than the viewport. The content exposes the current padded
viewport bounds as `--ak-overlay-available-width` and
`--ak-overlay-available-height`; apply them with an appropriate wrapping and
overflow policy for application content:

```css
.app-overlay-content {
  max-width: var(--ak-overlay-available-width);
  max-height: var(--ak-overlay-available-height);
  overflow: auto;
  overflow-wrap: anywhere;
}
```

Without that consumer rule, a long unbroken URL, hash, or identifier can remain
wider than a narrow viewport. The engine still clamps its position, but position
clamping alone cannot make oversized content fit.

## Keyboard interaction

Keyboard behavior follows the semantic role of each public component and is
preserved through `asChild` composition.

To act on an activated item, pass `onSelect` to `DropdownItem` and `MenuItem`,
and `onPress` to `MenubarItem`. A dialog opened from an item returns focus to
the menu's trigger when it closes.

| Surface                              | Keyboard contract                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button-like pressable controls       | `Enter` activates on keydown, `Space` activates on keyup, disabled controls do not activate, and caller cancellation still suppresses the component's default action.                                                                                                                                 |
| Checkbox, Switch, and RadioGroupItem | Native and `asChild` hosts activate with `Space`, not `Enter`. Radio-group arrows continue to move both focus and selection.                                                                                                                                                                          |
| Roving composites                    | Arrow keys move the single active tab stop and skip disabled items. Horizontal movement follows computed text direction; `Tab` leaves the composite or dismisses an open popup and continues to the next page control.                                                                                |
| Menu, Dropdown, Menubar, and Select  | Printable keys perform case-insensitive prefix matching against `textValue` (or rendered text), skip disabled items, wrap to the next match, and cycle when the same character is repeated. The buffer resets after 500 ms.                                                                           |
| Select                               | Typeahead works while either the closed trigger or open listbox has focus. Closed-trigger matches update the value; open-listbox matches move focus.                                                                                                                                                  |
| Menu, Dropdown, and Select content   | `Home` and `End` focus the first and last enabled item, including virtualized ones. With `Ctrl`, `Alt`, or `Meta`, or in a field that edits with them (text, number, range, date, `textarea`, `select`, contenteditable), they keep their normal meaning. On a closed Select trigger they do nothing. |
| Menubar                              | `Home` and `End` move to the first and last enabled trigger on the bar, or item in an open menu or submenu, on the same terms, whether or not `loop` is set.                                                                                                                                          |
| Accordion                            | Every enabled trigger remains in the page Tab sequence. Orientation arrows and Home/End provide optional direct navigation.                                                                                                                                                                           |
| RadioGroup                           | Arrows skip disabled radios and move focus and selection.                                                                                                                                                                                                                                             |
| ToggleGroup                          | Arrows move focus only; Enter or Space activates the focused toggle.                                                                                                                                                                                                                                  |
| ScrollArea                           | Its enabled scrollbar uses arrows for 40 CSS-pixel steps, PageUp/PageDown for one viewport, and Home/End for the boundaries.                                                                                                                                                                          |

Horizontal Slider arrows and Menubar submenu open/close arrows also follow the
nearest computed text direction. ScrollArea arrows remain physical scrolling
controls, so their left/right meaning does not mirror.

In an open menubar menu, the other horizontal arrow opens the next menu; only a
submenu trigger uses it to open its submenu. A `MenubarSubContent` opens to the
right of its trigger, or to the left in right-to-left text, unless `side` says
otherwise. While a submenu is open, resting the pointer on a sibling item
replaces or closes it after a short delay, so that the pointer can cross
siblings on its way into the submenu.

Spaces typed after a typeahead prefix can match multiword values; a standalone
`Space` remains an activation key. Typeahead only moves focus or selection. A
visible text field that filters options is a separate Combobox capability, not
Select behavior.

Native button branches default to `type="button"`. Direct `asChild` `<button>`
children get the same default unless the child supplies an explicit type. Opaque
custom child components own their rendered host type and must forward or set it
themselves.
Non-native `asChild` hosts receive button-role Enter/Space behavior. Component
defaults run only when neither an ancestor nor the caller canceled the event;
activation remains exactly once in either path.
Menu-item links preserve native Enter navigation, while Space maps to one click.

One `Tooltip` shows at a time. When focus or the pointer asks for one, any
other open tooltip closes, and a controlled one gets `onOpenChange(false)`. A
closed tooltip does not come back until it is focused or hovered again.

HoverCard is a non-modal interactive preview. Pointer opening does not move
focus. Tab can enter its content from the trigger, Escape restores the trigger,
and leaving its final control continues after the trigger.

Uncontrolled Checkbox, RadioGroup, Select, Switch, and Slider state returns to
its declared default when the nearest native form resets. Controlled values remain
owned by the caller.

### Standalone navigation menus

`Menu` is also the supported accessible primitive for an always-visible list
of navigation choices; it does not require a popover or trigger. Compose links
through `MenuItem asChild` so native navigation is preserved while arrow keys,
Home/End, and typeahead remain available without consumer event wiring.

```tsx
<Menu>
  <MenuContent aria-label="Choose a workspace">
    <MenuItem asChild textValue="Acme production">
      <a href="/workspaces/acme">
        <MenuItemIcon aria-hidden="true">
          <BuildingIcon />
        </MenuItemIcon>
        <MenuItemLabel>Acme</MenuItemLabel>
        <MenuItemDescription>Production workspace</MenuItemDescription>
      </a>
    </MenuItem>
  </MenuContent>
</Menu>
```

The default theme styles the content surface, item dividers, leading icon,
primary label, description, and hover/focus states. Use `textValue` whenever
structured children do not provide the intended typeahead phrase directly.

## Dynamic descendants

Dynamic descendants are a supported composition contract for
context-coordinated group families. Their parts may be written directly,
nested in caller markup, returned from an array `.map()`, or rendered with
Askr's `<For>`.

| Family         | Dynamic descendant contract                                 |
| -------------- | ----------------------------------------------------------- |
| `accordion`    | `AccordionItem` and its parts retain Accordion context.     |
| `dropdown`     | `DropdownItem` retains Dropdown and content context.        |
| `menu`         | `MenuItem` retains Menu and content context.                |
| `menubar`      | Menus, content, submenus, and items retain Menubar context. |
| `radio-group`  | `RadioGroupItem` retains RadioGroup context.                |
| `select`       | Select groups, labels, and items retain Select context.     |
| `slider`       | Track, range, and thumb parts retain Slider context.        |
| `toggle-group` | `ToggleGroupItem` retains ToggleGroup context.              |

Use stable `key` props for array-mapped children and a stable `by` selector for
`<For>`. Dynamically reordered `MenubarMenu` children should also provide a
stable, unique `value`; it preserves each menu's trigger, content, and portal
identity as its position changes. Duplicate sibling values are rejected.

Keyboard order follows the order of the items on the page, not the order they
render in. Virtualized items take their position from their row instead.

## Virtualization

```ts
import { VirtualList, VirtualTable } from '@askrjs/ui';
import { VirtualList as VirtualListSubpath } from '@askrjs/ui/virtual-list';
import { VirtualTable as VirtualTableSubpath } from '@askrjs/ui/virtual-table';
```

`VirtualList` keeps list rendering headless while the caller supplies the row
component. `VirtualTable` renders native table elements with interactive grid
semantics while the caller supplies column metadata and cell renderers. Give a
virtual table an accessible name and a bounded viewport. Keyboard row selection
is handled only while the grid itself has focus; links, buttons, and form
controls rendered inside cells retain their native click, focus, and keyboard
behavior.

The arrow, `Home`, `End`, `PageUp` and `PageDown` keys select a row and bring it
fully into view. `Enter` calls `onRowClick` for the selected row, so the event
is a `MouseEvent` or a `KeyboardEvent`. The grid points
`aria-activedescendant` at the selected row while that row is mounted.

Accordion items may be rendered as VirtualList or VirtualTable rows. Their
roving-focus positions use the full dataset indices exposed by the virtual row,
so navigation can scroll to and restore focus on an item outside the current
mounted window.

## See also

- [askr-ui](./askr-ui.md)
- [Composition](./composition.md)
