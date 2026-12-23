import type * as Monaco from 'monaco-editor';
import type { MonacoNamespace } from './monaco-editor.types';

type KeptModel = {
  model: Monaco.editor.ITextModel;
  viewState: Monaco.editor.ICodeEditorViewState | null;
};

/** @internal The models one `MonacoEditor` keeps, one for each path. */
export type OwnedModels = {
  kept: Map<string, KeptModel>;
  /** The kept model the editor is showing, if it is one of ours. */
  shown: Monaco.editor.ITextModel | null;
};

/**
 * The editors keeping each wrapper-created model. A model is disposed when the
 * last of them releases it, so unsaved text survives for the others.
 */
const holders = new WeakMap<Monaco.editor.ITextModel, Set<OwnedModels>>();

/**
 * Models holding nothing that belongs to their path, only a placeholder, with
 * the version they were created at.
 */
const placeholders = new WeakMap<Monaco.editor.ITextModel, number>();

/** Note that a new model has yet to receive the text of its own path. */
export function markPlaceholder(model: Monaco.editor.ITextModel) {
  placeholders.set(model, model.getAlternativeVersionId());
}

/**
 * Write a changed `value` as an edit that can be undone. Undo never leads back
 * to a placeholder: its history goes, but not what was typed over it.
 */
export function writeValue(model: Monaco.editor.ITextModel, value: string) {
  const version = placeholders.get(model);
  placeholders.delete(model);
  if (model.getValue() === value) return;
  if (version !== undefined) {
    if (model.getAlternativeVersionId() === version) {
      model.setValue(value);
      return;
    }
    model.setValue(model.getValue());
  }
  model.pushStackElement();
  model.pushEditOperations(
    [],
    [{ range: model.getFullModelRange(), text: value }],
    () => null
  );
  model.pushStackElement();
}

export function createOwnedModels(): OwnedModels {
  return { kept: new Map(), shown: null };
}

function release(owner: OwnedModels, key: string) {
  const entry = owner.kept.get(key);
  if (!entry) return;
  owner.kept.delete(key);
  if (owner.shown === entry.model) owner.shown = null;
  const sharing = holders.get(entry.model);
  sharing?.delete(owner);
  if (!sharing?.size && !entry.model.isDisposed()) entry.model.dispose();
}

/** Release every model the editor keeps. */
export function releaseAll(owner: OwnedModels) {
  for (const key of Array.from(owner.kept.keys())) release(owner, key);
}

/** Release the shown model, after an editor could not be created for it. */
export function releaseShown(owner: OwnedModels) {
  for (const [key, entry] of owner.kept) {
    if (entry.model === owner.shown) release(owner, key);
  }
}

/** Remember the cursor, selection and scroll position of the shown model. */
export function saveShownViewState(
  owner: OwnedModels,
  editor: Monaco.editor.IStandaloneCodeEditor | null
) {
  const model = editor?.getModel();
  if (!model || model !== owner.shown) return;
  for (const entry of owner.kept.values()) {
    if (entry.model === model) entry.viewState = editor!.saveViewState();
  }
}

export function shownViewState(owner: OwnedModels) {
  for (const entry of owner.kept.values()) {
    if (entry.model === owner.shown) return entry.viewState;
  }
  return null;
}

/**
 * Show the model for `uri`, creating it on first use. Returns whether it was
 * created. Throws when the path belongs to the application, or when another
 * editor is showing it.
 */
export function showOwnedModel(
  owner: OwnedModels,
  monaco: MonacoNamespace,
  uri: Monaco.Uri | undefined,
  create: () => Monaco.editor.ITextModel
): boolean {
  const key = uri ? uri.toString() : '';
  owner.shown = null;
  if (owner.kept.get(key)?.model.isDisposed()) release(owner, key);

  const existing = uri ? monaco.editor.getModel(uri) : null;
  const sharing = existing ? holders.get(existing) : undefined;
  if (
    existing &&
    (!sharing?.size ||
      Array.from(sharing).some(
        (other) => other !== owner && other.shown === existing
      ))
  ) {
    throw new Error(
      `@askrjs/monaco: path "${uri!.toString()}" already has a Monaco model. ` +
        'Pass that model through the model prop when sharing is intentional.'
    );
  }

  const known = owner.kept.get(key);
  // An application may have replaced the model at this URI with another one.
  if (known && existing && known.model !== existing) release(owner, key);

  let entry = owner.kept.get(key);
  const created = !entry && !existing;
  if (!entry) {
    const model = existing ?? create();
    entry = { model, viewState: null };
    owner.kept.set(key, entry);
    const set = holders.get(model) ?? new Set();
    holders.set(model, set.add(owner));
  }
  owner.shown = entry.model;
  return created;
}
