# Package Overview

`@askrjs/monaco` is the ESM-only Askr-facing wrapper for Monaco Editor.

It publishes a thin `MonacoEditor` host that forwards real Monaco models,
options, lifecycle hooks, and imperative escape hatches instead of recreating
Monaco's API in wrapper-specific props.

Controlled value updates preserve Monaco's editor instance and its
imperatively managed DOM. Updating parent Askr state from
`onDidChangeModelContent` does not require remounting the wrapper.

Askr may transiently detach a callback ref while reconciling a controlled
parent update. The wrapper retains its imperative host through that detach and
uses component cleanup as the authoritative unmount boundary. Consequently,
focus, selection, undo/redo history, and completion state stay attached to the
same editor and model. On a real unmount, `onUnmount` runs once before the
wrapper clears refs and disposes its editor and wrapper-owned model; callers
should use that hook to dispose registrations they create in `onMount`.

## Loading Monaco

`loadMonaco` may be written inline. The loader the editor starts with is kept
while its load is pending and once it has loaded: a re-render that passes another
function does not restart it. To switch loaders on purpose, give the editor a
new `key`.

`overrideServices` is read when the editor is created, so it may be written
inline: a re-render that passes another object changes nothing. Monaco itself
applies overrides only when the first editor of the page is created; a new `key`
recreates the editor but does not replace services that Monaco already has.

`beforeMount` is called once for each editor that is created. Re-renders while it
is pending wait for that call.

A failure of `loadMonaco`, `beforeMount`, the model for `path`, or editor
creation is tried again on the next render, with the props of that render.
`onError` is not called again for the same step with an error of the same name
and message, until that step has worked or `path`, `model` or `monaco` has
changed. So an `onError` that stores the error in state causes one more render
and one more attempt, not an endless loop. An error whose message differs every
time is reported every time.

## Switching files with `path`

Without a `model` prop, the editor keeps one model for each `path` it has shown,
as `@monaco-editor/react` does:

- A new path gets a model from `value`, or else `defaultValue`, or else empty
  text. `language` sets its language, and Monaco infers one from the path when
  it is omitted.
- Returning to an earlier path shows its model again with its text, including
  unsaved edits, its undo history, cursor, selection and scroll position.
  `defaultValue` is not applied again.
- A path opened for the first time starts with the `value`, or else the
  `defaultValue`, of that render.
- After that, `value` is written only when the value itself changes, as
  `@monaco-editor/react` does. Changing `path` alone writes nothing, and neither
  does a re-render with the same `value`, so neither replaces unsaved text.
  A changed `value` is written to the model of the current `path` as an edit that
  can be undone, including in a read-only editor.
- While a new file's text is loading, the previous file's text may still be
  passed, for example by `resource`. A new path opened that way shows it until
  its own `value` arrives. Undo does not lead back to it, unless the user typed
  during that time. Pass `undefined` while the text loads to start empty instead.
- A changed `value` replaces unsaved text (undo brings it back). To keep edits
  when a parent reloads a file, store them for each path and pass them as
  `value`.
- Switching models does not raise Monaco content-change events. A `value` that
  changes the model already shown does.

All kept models are disposed when the editor unmounts or its Monaco namespace
changes. `onUnmount` runs first, so read unsaved text there with
`monaco.editor.getModel(uri)`. Memory grows with the number of paths visited.

Only one editor shows a wrapper-owned path at a time. Once it has switched away,
another editor in the same Monaco namespace may show that path: they share the
model and its unsaved text, which its own first `value` does not replace, and
it is disposed when both have unmounted. A path
whose model the application created, or that another editor is showing, is
reported to `onError` and leaves the editor without a model; pass such a model
through `model` instead.

## Published surface

- `@askrjs/monaco`
- `@askrjs/monaco/package.json` (installed metadata)

## Install

```sh
npm install @askrjs/monaco monaco-editor
```

## Import

```tsx
import { MonacoEditor } from '@askrjs/monaco';
import * as monaco from 'monaco-editor';

const model = monaco.editor.createModel(
  'const answer = 42;',
  'typescript',
  monaco.Uri.parse('file:///src/example.ts')
);

<MonacoEditor
  monaco={monaco}
  model={model}
  options={{ automaticLayout: true }}
/>;
```

## Wrapper contract

- `options` forwards raw Monaco construction options.
- `model` lets callers retain full Monaco model ownership when needed.
- `value`, `defaultValue`, `language`, and `path` cover wrapper-owned internal models.
- Simultaneously shown wrapper-owned `path` values must be unique. To share a URI-backed model,
  resolve it with `monaco.editor.getModel(uri)` and pass it explicitly through
  `model`.
- `beforeMount`, `onMount`, `onUnmount`, `editorRef`, and `monacoRef` expose the underlying Monaco lifecycle directly.

For deterministic editor tests and production worker loading, see
[Testing editor interactions](./testing.md) and
[Vite and Rolldown lazy workers](./vite-lazy-workers.md).

See the README's [0.5 migration guidance](../README.md#migrating-to-05) for removed names and paths.
