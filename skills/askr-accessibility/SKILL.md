---
name: askr-accessibility
description: "Audit or repair the accessible experience of an Askr screen. Use for keyboard paths, focus restoration, announcements, labels, validation and assistive technology regressions."
license: Apache-2.0
---

# Askr accessibility

Describe the task in the user's terms. Walk it by keyboard and inspect
the accessibility tree at the first point a name, action, state or next
step is missing. Prefer native controls for their native behavior.
Use `@askrjs/ui` for coordinated behavior such as menu navigation or
dialog focus. Check what the chosen themed part actually renders.

## Bad

Give every copy of the email field `id="email"` and its error
`id="email-error"`. Open the same record in a dialog over the page.
Clicking the dialog label can focus the page field, and the dialog input
can announce the page's error.

## Good

Pass distinct IDs such as `delivery-42-email` and `edit-42-email`. Derive
the hint and error IDs from the input ID so each label and message stays
with its own control.

```tsx
export function EmailField({ id, error }: { id: string; error?: string }) {
  const hint = id + "-hint";
  const issue = id + "-error";
  return (
    <div>
      <label htmlFor={id}>Email</label>
      <input id={id} type="email" name="email"
        aria-invalid={error ? "true" : undefined}
        aria-describedby={error ? hint + " " + issue : hint} />
      <p id={hint}>Used for delivery updates.</p>
      {error ? <p id={issue}>{error}</p> : null}
    </div>
  );
}
```

Supply a stable, whitespace-free ID from the caller. Include an instance
namespace and an encoded public record key. A main panel and a dialog for
the same record need distinct IDs even across portals. Preserve them
through sorting and hydration. On failed submit keep input, surface an
error summary or focus the first invalid field, and check the associated
message can be reached without seeing color.

## Follow the complete interaction

- Open a dialog with the keyboard. Check the accessible title, initial
  focus, Tab and Shift+Tab containment. Open a child menu. One Escape
  should dismiss the innermost layer. On final dismissal return focus
  to the trigger or a logical survivor if the row was deleted.
- For a sortable table, keep the header relationship, put the action in
  a button and expose the active sort direction. Preserve a usable
  reading order at narrow widths and zoom.
- Announce completed work and actionable failures once. Keep a status
  region mounted for updates and avoid reading every streamed token.
  Check reduced motion, visible focus and a non-color signal for selection.

Use a browser for focus, layout and native activation. Report which paths
were automated, which were inspected, and any screen-reader behavior that
still needs direct observation.
