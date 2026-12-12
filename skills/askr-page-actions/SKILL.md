---
license: Apache-2.0
name: askr-page-actions
description: Build or debug Askr route-bound writes using defineAction, ActionForm, action().submit, and server handleAction. Use for native POST fallback, validation, redirects, and query invalidation.
---

# Askr page actions

Trace a write from the form to its descriptor, the matched page and the
registered server handler. Decide whether success should navigate or
update the current screen in place.

## Bad

Add `onClick={() => edit.submit({ name })}` to the Save button inside
an `ActionForm`. The click starts a client request and the button still
submits the form. One click can rename the project twice, even if the
browser cancels the first response.

## Good

For a rename followed by navigation, let the form own the POST. Match
the input name to the schema key and keep the descriptor browser-safe.

```tsx
import { ActionForm, defineAction } from "@askrjs/askr/actions";
import { queryScope } from "@askrjs/askr/data";
import { schema } from "@askrjs/schema";

export const rename = defineAction({
  id: "projects.rename",
  input: schema.object({ name: schema.string({ minLength: 2 }) }),
  invalidates: [queryScope("projects").prefix()],
});

export function RenameProject() {
  return (
    <ActionForm action={rename}>
      <label>Project name <input name="name" required minLength={2} /></label>
      <button type="submit">Save</button>
    </ActionForm>
  );
}
```

This example assumes project readers build keys with `queryScope("projects")`.
Use that scope's prefix for client invalidation. A literal `"projects"`
won't match its encoded keys.

Declare `actions: [rename]` on the page that accepts the write. Register
`handleAction(rename, handler)` from `@askrjs/server/askr` in the server's
`createAskrApp` options under `actions.handlers`. Keep credentials and
persistence there. Resolve the record using route parameters and check the
caller's access before writing. For a pre-login form, check the CSRF session
strategy because the default relies on authenticated session state.

Check with JavaScript disabled. Expect one POST, the action and CSRF
fields, and a 303 redirect on success. To display a 422 response, call
`const edit = action(rename)` unconditionally at the top of the component
and read `edit.state().error`. For an `ActionValidationError`, restore
`values.name` and show `fieldErrors.name` beside the input.

## When the editor must stay open

Use the same `edit` handle for the enhanced form. Handle the form's
`onSubmit` and call `event.preventDefault()` before awaiting anything.
Check `edit.state().pending`, then await `edit.submit({ name })` in a
`try` block. Catch rejections, retain the draft and show the validation
or request error. Verify both Enter and a button click send one request.
For a caller-owned cancellation, pass `{ signal }` as the second argument.

When submissions overlap, only the latest updates action state and follows
redirects. Earlier callers still settle and successful writes can invalidate
queries. Check stale completions before adding callback-driven UI updates.
Cancelling a request cannot undo a committed server write.
