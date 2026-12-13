---
name: askr-ui-composition
description: "Compose @askrjs/ui or themed behavior primitives. Use for asChild hosts, controlled state, nested overlays, event cancellation and broken refs. For visual tokens use Askr theming."
license: Apache-2.0
---

# Askr UI composition

Inspect the installed component entry point and one working caller.
Choose a native element for simple actions, `@askrjs/ui` for unstyled
behavior, or the matching `@askrjs/themes` composition for shipped styling.
A component name in a styling catalog alone does not promise keyboard
handling. Verify its props and the rendered accessibility tree.

## Bad

`<DialogTrigger><button>Details</button></DialogTrigger>` nests a button
inside the trigger's default button. Focus can land on a different element
from the one that announces whether the dialog is open.

## Good

Use `<DialogTrigger>Details</DialogTrigger>` for the default button.
When the design calls for an existing button, let `asChild` attach the
trigger behavior and ARIA attributes to that single element.

```tsx
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogOverlay,
  DialogPortal, DialogTitle, DialogTrigger,
} from "@askrjs/ui/dialog";

export function Details() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button">Details</button>
      </DialogTrigger>
      <DialogPortal>
        <DialogOverlay />
        <DialogContent>
          <DialogTitle>Delivery details</DialogTitle>
          <DialogDescription>Orders ship on weekdays.</DialogDescription>
          <DialogClose>Close</DialogClose>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
```

## Diagnose at the host

1. Let the root own local state. If the workflow must decide when to
   close, bind `open` and `onOpenChange` together. A controlled callback
   requests a change. Verify the owner accepts it and passes the value back.
2. With `asChild` provide a single compatible host that receives the
   primitive's props and ref. Start with a native element, then restore
   the wrapper. Inspect actual button nesting, type, disabled state,
   ARIA links and both refs on attach and detach.
3. Trace one activation from the host to the owner. Preserve caller
   cancellation where supported. Avoid handling the same gesture in both
   `onPress` and `onClick`. A pointer moving onto a submenu may open it
   before a click toggles it again.
4. Inspect portal content from the document, outside the trigger subtree.
   Check Escape, outside press, keyboard opening and returned focus with
   nested layers. If a popup opens behind a dialog, review portal placement
   and theme layers before changing z-index.
