/**
 * Control flow as ordinary components.
 *
 * `Show`, `Case`, and `For` are element types like any other component: they
 * render lazily in their own lifetime, read their sources in their own
 * render, and never claim hook slots in the component that uses them. A
 * branch is wrapped in a keyed fragment so switching branches replaces the
 * branch's lifetime instead of patching one branch's DOM into another's.
 */

import { ELEMENT_TYPE, Fragment, type JSXElement } from '../../common/jsx';
import type { Props } from '../../common/props';
import { recordUndo } from '../component/journal';
import { isRendering } from '../component/render-state';
import { notifySource, trackSource, type Source } from '../reactive/graph';
import { currentComponent, hookSlot, onCommit } from './hooks';
import type { RenderableChild } from '../../common/vnode';

type Renderable = unknown;

function element(
  type: unknown,
  props: Props,
  key: string | number | null = null
): JSXElement {
  return { $$typeof: ELEMENT_TYPE, type, props, key } as JSXElement;
}

function branch(key: string | number, children: Renderable): JSXElement {
  return element(Fragment, { children }, key);
}

function resolve<T>(value: T | (() => T)): T {
  return typeof value === 'function' ? (value as () => T)() : value;
}

function isPresent(value: unknown): boolean {
  return value !== null && value !== undefined && value !== false;
}

// ---------------------------------------------------------------------------
// Show

type ShowSource<T> = T | (() => T);
type Truthy<T> = T extends false | '' | 0 | 0n | null | undefined ? never : T;

export type ShowProps<T> = {
  when: ShowSource<T>;
  fallback?: RenderableChild;
  children: RenderableChild | ((value: Truthy<T>) => RenderableChild);
};

/** Render `children` while `when` is truthy, otherwise `fallback`. */
export function Show<T>(props: ShowProps<T>): JSXElement | null {
  const value = resolve(props.when);
  if (value) {
    const children =
      typeof props.children === 'function'
        ? (props.children as (value: Truthy<T>) => Renderable)(
            value as Truthy<T>
          )
        : props.children;
    return branch('show:when', children);
  }
  return isPresent(props.fallback)
    ? branch('show:fallback', props.fallback)
    : null;
}

// ---------------------------------------------------------------------------
// Case / Match

export type MatchChild = Renderable | (() => Renderable);

export type MatchProps = {
  key?: string | number | null;
  when: unknown;
  children: MatchChild;
};

export type CaseProps = {
  fallback?: Renderable;
  children?: unknown;
};

/** Declares one branch of a {@link Case}; only valid as its direct child. */
export function Match(_props: MatchProps): null {
  throw new Error(
    '[askr] <Match> may only be used as a direct child of <Case>.'
  );
}

function flatten(children: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(children)) {
    for (const child of children) flatten(child, out);
  } else if (isPresent(children)) {
    out.push(children);
  }
  return out;
}

/** Render the first {@link Match} whose `when` is truthy, else `fallback`. */
export function Case(props: CaseProps): JSXElement | null {
  const children = flatten(props.children);
  for (let index = 0; index < children.length; index++) {
    const child = children[index] as JSXElement;
    if (typeof child !== 'object' || child === null || child.type !== Match) {
      throw new Error('[askr] <Case> only accepts <Match> children.');
    }
  }
  for (let index = 0; index < children.length; index++) {
    const child = children[index] as JSXElement;
    const matchProps = child.props as MatchProps;
    if (!resolve(matchProps.when)) continue;
    const key =
      child.key == null
        ? `match:${index}`
        : `match:${index}:${typeof child.key}:${String(child.key)}`;
    return branch(key, resolve(matchProps.children as () => Renderable));
  }
  return isPresent(props.fallback)
    ? branch('case:fallback', props.fallback)
    : null;
}

// ---------------------------------------------------------------------------
// For

/** A list, or a getter returning one (`null`/`undefined` render nothing). */
type ForEachSource<T> = ForEachGetter<T> | ForEachList<T>;

type ForEachGetter<T> = () => readonly T[] | null | undefined;

/** A list that is not also callable: a `state()` getter is both. */
type ForEachList<T> = readonly T[] & { readonly call?: never };

/** How rows are identified: by a key function, or by position. */
type ForKeying<T, K extends string | number> =
  | { by: (item: T, index: number) => K; byIndex?: never }
  | { by?: never; byIndex: true };

type ForRowProps<T> = {
  rowDeps?: readonly unknown[];
  fallback?: Renderable;
  children: (item: T, index: () => number) => Renderable;
};

export type ForProps<T, K extends string | number = string | number> = {
  each: ForEachSource<T>;
} & ForRowProps<T> &
  ForKeying<T, K>;

interface RowCallback<T> {
  deps: readonly unknown[];
  render: ForRowProps<T>['children'];
}

function rowCallback<T>(
  props: ForRowProps<T>,
  previous?: RowCallback<T>
): RowCallback<T> | undefined {
  const deps = props.rowDeps;
  if (deps === undefined) return undefined;
  // Compare the dense snapshot so a hole in the new list reads as undefined.
  if (
    previous &&
    previous.deps.length === deps.length &&
    previous.deps.every((value, i) => Object.is(value, deps[i]))
  ) {
    return previous;
  }
  // A dependency change must invalidate retained rows even if the parent
  // passes the same function instance. Keep one renderer per dependency list.
  const render = props.children;
  return { deps: [...deps], render: (item, index) => render(item, index) };
}

interface RowRecord extends Source {
  position: number;
  readonly readIndex: () => number;
}

interface RowProps<T> extends Props {
  item: T;
  row: RowRecord;
  render: (item: T, index: () => number) => Renderable;
}

/** Each row tracks its own reactive reads, including optional index reads. */
function ForRow<T>(props: RowProps<T>): Renderable {
  return props.render(props.item, props.row.readIndex);
}

function recordRowUndo(undo: () => void): void {
  if (isRendering() && !currentComponent()?.server) recordUndo(undo);
}

function createRow(position: number): RowRecord {
  // The row itself is the source. Only a tracked index read needs observers.
  const row: RowRecord = {
    position,
    _observers: null,
    readIndex: () => {
      trackSource(row);
      return row.position;
    },
  };
  return row;
}

function moveRow(row: RowRecord, position: number): void {
  row.position = position;
  notifySource(row);
}

function validateKey(key: unknown, index: number): void {
  if (key === null || key === undefined) {
    throw new Error(
      `[askr] Invalid For key detected at index ${index}: ${String(key)}. ` +
        'Keys should be stable, non-null, and unique within a For list.'
    );
  }
}

export type ForGetterProps<T, K extends string | number = string | number> = {
  each: ForEachGetter<T>;
} & ForRowProps<T> &
  ForKeying<T, K>;

/**
 * Render one row per item, keyed by `by` (or by position with `byIndex`).
 * Each row receives the original item from `each`.
 */
// A `state()` getter is also an array (`[getter, setter]`): the getter overload
// comes first so its items keep their element type.
export function For<T, K extends string | number = string | number>(
  props: ForGetterProps<T, K>
): Renderable;
export function For<T, K extends string | number = string | number>(
  props: ForProps<T, K>
): Renderable;
export function For<T, K extends string | number = string | number>(
  props: ForProps<T, K> | ForGetterProps<T, K>
): Renderable {
  const by = props.by;
  if (!by && props.byIndex !== true) {
    throw new Error(
      '[Askr] <For> requires a stable `by` key function or `byIndex={true}`.'
    );
  }
  if (by && props.byIndex) {
    throw new Error('[Askr] <For> accepts `by` or `byIndex`, not both.');
  }
  const instance = currentComponent();
  const slot = instance
    ? hookSlot(instance, 'for', () => ({
        rows: new Map<unknown, RowRecord>(),
        callback: undefined as RowCallback<T> | undefined,
      }))
    : undefined;
  const rows = slot?.rows ?? new Map<unknown, RowRecord>();
  const items = resolve(props.each) ?? [];
  if (items.length === 0) {
    if (instance && slot)
      onCommit(instance, () => {
        rows.clear();
        slot.callback = undefined;
      });
    return isPresent(props.fallback)
      ? branch('for:fallback', props.fallback)
      : null;
  }

  const callback = rowCallback(props, slot?.callback);
  const render = callback?.render ?? props.children;
  const output: JSXElement[] = [];
  // Starting empty, the registry itself tracks duplicates and one journal
  // entry can undo every insertion. Retained rows need independent undo.
  const live = rows.size ? new Set<unknown>() : null;
  if (!live) recordRowUndo(() => rows.clear());
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const key = by ? by(item, index) : index;
    validateKey(key, index);
    const retained = rows.get(key);
    if (live ? live.has(key) : retained !== undefined) {
      throw new Error(
        `[askr] Duplicate For key detected: ${String(key)}. ` +
          'Keys should be stable, non-null, and unique within a For list.'
      );
    }
    const row = retained ?? createRow(index);
    if (!retained) {
      rows.set(key, row);
      if (live) recordRowUndo(() => rows.delete(key));
    } else if (row.position !== index) {
      const previous = row.position;
      moveRow(row, index);
      recordRowUndo(() => moveRow(row, previous));
    }
    live?.add(key);
    output.push(element(ForRow, { item, row, render }, key as string | number));
  }

  if (instance && slot) {
    onCommit(instance, () => {
      slot.callback = callback;
      if (!live) return;
      for (const key of rows.keys()) if (!live.has(key)) rows.delete(key);
    });
  }
  return output;
}
