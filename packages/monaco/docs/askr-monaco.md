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

## Switching files with `path`

Without a `model` prop, the editor keeps one model for each `path` it has shown,
as `@monaco-editor/react` does:

- A new path gets a model from `value`, or else `defaultValue`, or else empty
  text. `language` sets its language, and Monaco infers one from the path when
  it is omitted.
- Returning to an earlier path shows its model again with its text, including
  unsaved edits, its undo history, cursor, selection and scroll position.
  `defaultValue` is not applied again.
- `value` belongs to the `path` it is rendered with. It replaces the text of
  that model, which clears its undo history if the text differs. Change both in
  the same render. While the new file's text is loading, pass
  `value={undefined}`; passing the previous file's text writes it into the new
  file.
- Switching models does not raise Monaco content-change events. A `value` that
  changes the model already shown does.

All kept models are disposed when the editor unmounts or its Monaco namespace
changes. `onUnmount` runs first, so read unsaved text there with
`monaco.editor.getModel(uri)`. Memory grows with the number of paths visited.

Only one editor shows a wrapper-owned path at a time. Once it has switched away,
another editor in the same Monaco namespace may show that path: they share the
model and its unsaved text, and it is disposed when both have unmounted. A path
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
