/**
 * What a render result means, independent of any host.
 *
 * `normalizeChildren()` flattens a component's return value into child
 * descriptors: text, an element, a component, a fragment, a function child
 * (fine-grained dynamic content), or a native DOM node. The DOM renderer and the SSR
 * renderer both consume descriptors, so they cannot disagree about what a
 * value renders.
 */

import type { ComponentFunction } from '../../common/component';
import {
  ELEMENT_TYPE,
  STATIC_CHILDREN,
  isFragmentType,
} from '../../common/jsx';
import { warnOncePerObject } from '../../common/dev-warnings';
import type { Props } from '../../common/props';

declare const __ASKR_DEVELOPMENT_BUILD__: boolean;

/** Values already reported as unrenderable children. */
const warnedChildren = new WeakSet<object>();

export const PLACE_RADIX = 65536;
export const ELEMENT = 0;
export const TEXT = 1;
export const COMPONENT = 2;
export const FRAGMENT = 3;
export const FUNCTION = 4;
/** A host node supplied directly as a child (e.g. an ErrorBoundary fallback). */
export const NATIVE = 7;
/** Explicitly adopted DOM node, used by an error-boundary fallback. */
export const NATIVE_TYPE = Symbol.for('askr.core.native');

export type Key = string | number | symbol;

/**
 * Where a child is written. JSX child lists are fixed, so a position in one
 * (empty positions count) identifies the child from render to render. The
 * position is `index + 1`, with one base-65536 digit per nested JSX list. A
 * child outside any JSX list has place 0. The items of any other array (one
 * that code built) share that array's place, negated so that it shows.
 */
export type Place = number;

/** Places above this stay as they are, so that they remain exact integers. */
const PLACE_LIMIT = 2 ** 32;

function isStaticList(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    (value as { [STATIC_CHILDREN]?: boolean })[STATIC_CHILDREN] === true
  );
}

/** The place of the items of a code-built array found at `place`. */
function itemPlace(place: Place, placed: boolean): Place {
  // Already marked inside another such array; 0 has nothing below it to mark.
  return placed && place !== 0 ? -place : place;
}

/** The value written at `place` within `value`, if `value` has that place. */
function writtenAt(value: unknown, place: Place): unknown {
  if (place === 0) return value;
  const list = writtenAt(value, Math.floor(place / PLACE_RADIX));
  return isStaticList(list) ? list[(place % PLACE_RADIX) - 1] : undefined;
}

/**
 * Whether the render result `value` still has the JSX position `place`,
 * filled or not. A child that was there may not move to another position.
 */
export function hasPlace(value: unknown, place: Place): boolean {
  if (place === 0) return false;
  const parent = Math.floor(place / PLACE_RADIX);
  const list = writtenAt(value, parent);
  if (isStaticList(list)) return place % PLACE_RADIX <= list.length;
  // Whatever replaced an enclosing list still occupies that position.
  return parent !== 0 && hasPlace(value, parent);
}

export type ChildDescriptor = { place: Place } & (
  | { kind: typeof TEXT; key: undefined; text: string }
  | { kind: typeof ELEMENT; key: Key | undefined; tag: string; props: Props }
  | {
      kind: typeof COMPONENT;
      key: Key | undefined;
      fn: ComponentFunction;
      props: Props;
    }
  | {
      kind: typeof FRAGMENT;
      key: Key | undefined;
      children: unknown;
      /** Lifetime owner for the children, when not the rendering component. */
      owner?: unknown;
    }
  | { kind: typeof FUNCTION; key: undefined; fn: () => unknown }
  | { kind: typeof NATIVE; key: undefined; node: object }
);

/**
 * Element type rendering its children in place but owned by `props.owner`:
 * portal content lives at its host's position and in its writer's lifetime.
 */
export const OWNED_TYPE = Symbol.for('askr.core.owned');

interface ElementLike {
  $$typeof?: unknown;
  type?: unknown;
  props?: Props | null;
  key?: unknown;
  children?: unknown;
}

function propsOf(vnode: ElementLike): Props {
  const props = (vnode.props ?? {}) as Props;
  if (props.children === undefined && vnode.children !== undefined) {
    return { ...props, children: vnode.children };
  }
  return props;
}

function keyOf(vnode: ElementLike): Key | undefined {
  const key = vnode.key ?? vnode.props?.key;
  return key === null || key === undefined ? undefined : (key as Key);
}

function isHostNode(value: object): boolean {
  return typeof Node !== 'undefined' && value instanceof Node;
}

/** A function child's result treats nested functions as values. */
export function functionChildOutput(value: unknown): unknown {
  if (typeof value === 'function') return null;
  if (Array.isArray(value)) {
    const mapped = value.map(functionChildOutput);
    // Keep the static-children mark so a JSX child list stays one.
    if ((value as { [STATIC_CHILDREN]?: boolean })[STATIC_CHILDREN]) {
      Object.defineProperty(mapped, STATIC_CHILDREN, { value: true });
    }
    return mapped;
  }
  if (value && typeof value === 'object') {
    const vnode = value as ElementLike;
    if (isFragmentType(vnode.type)) {
      const props = propsOf(vnode);
      return {
        ...vnode,
        props: { ...props, children: functionChildOutput(props.children) },
      };
    }
  }
  return value;
}

/** The descriptor's identity for matching against a previous render. */
export function descriptorType(child: ChildDescriptor): unknown {
  switch (child.kind) {
    case ELEMENT:
      return child.tag;
    case COMPONENT:
      return child.fn;
    case NATIVE:
      return child.node;
    default:
      return child.kind;
  }
}

export function normalizeChildren(
  value: unknown,
  out?: ChildDescriptor[],
  place: Place = 0,
  /** Whether a JSX list here gives its children places of their own. */
  placed = true
): ChildDescriptor[] {
  const child = describeChildren(value, out, place, placed);
  if (Array.isArray(child)) return child;
  if (!out) return child ? [child] : [];
  if (child) out.push(child);
  return out;
}

/**
 * A fresh mount can consume a single child directly. Only lists need a
 * descriptor array. Nested lists append to the same buffer before any
 * sibling is created, so iterators and JSX getters are evaluated once.
 */
export function describeChildren(
  value: unknown,
  out?: ChildDescriptor[],
  place: Place = 0,
  placed = true
): ChildDescriptor | ChildDescriptor[] | null {
  if (value === null || value === undefined || typeof value === 'boolean') {
    return null;
  }
  switch (typeof value) {
    case 'string':
      return { kind: TEXT, key: undefined, place, text: value };
    case 'function':
      return {
        kind: FUNCTION,
        key: undefined,
        place,
        fn: value as () => unknown,
      };
    case 'object':
      break;
    default:
      return { kind: TEXT, key: undefined, place, text: String(value) };
  }

  if (Array.isArray(value)) {
    out ??= [];
    if (placed && place < PLACE_LIMIT && isStaticList(value)) {
      const base = place * PLACE_RADIX;
      for (let i = 0; i < value.length; i++) {
        normalizeChildren(value[i], out, base + i + 1);
      }
    } else {
      const shared = itemPlace(place, placed);
      for (const item of value) normalizeChildren(item, out, shared, false);
    }
    return out;
  }

  if (isHostNode(value)) {
    // Imperative nodes are not JSX children. A boundary fallback wraps the
    // node explicitly so it can still be adopted at its own position.
    if (__ASKR_DEVELOPMENT_BUILD__) {
      warnOncePerObject(
        warnedChildren,
        value,
        '[Askr] A DOM node was passed as a child and is not rendered. Attach it from a ref callback instead.'
      );
    }
    return null;
  }

  const vnode = value as ElementLike;
  if (vnode.$$typeof !== ELEMENT_TYPE) {
    if (Symbol.iterator in (value as object)) {
      out ??= [];
      const shared = itemPlace(place, placed);
      for (const item of value as Iterable<unknown>) {
        normalizeChildren(item, out, shared, false);
      }
      return out;
    }
    // Only JSX runtime output is an element. Plain data objects, including
    // JSON that happens to carry a `type` field, have no visual
    // representation. A surrounding array can still contain renderable
    // siblings after one of these values.
    if (
      __ASKR_DEVELOPMENT_BUILD__ &&
      typeof (value as { then?: unknown }).then === 'function'
    ) {
      warnOncePerObject(
        warnedChildren,
        value as object,
        '[Askr] A Promise was passed as a child and is not rendered. Read its value with resource() and render the result.'
      );
    }
    return null;
  }
  const type = vnode.type;

  const key = keyOf(vnode);
  if (typeof type === 'string') {
    return { kind: ELEMENT, key, place, tag: type, props: propsOf(vnode) };
  } else if (typeof type === 'function') {
    return {
      kind: COMPONENT,
      key,
      place,
      fn: type as ComponentFunction,
      props: propsOf(vnode),
    };
  } else if (type === OWNED_TYPE) {
    const props = propsOf(vnode);
    return {
      kind: FRAGMENT,
      key,
      place,
      children: props.children,
      owner: props.owner,
    };
  } else if (isFragmentType(type)) {
    return { kind: FRAGMENT, key, place, children: propsOf(vnode).children };
  } else if (type === NATIVE_TYPE) {
    return {
      kind: NATIVE,
      key: undefined,
      place,
      node: propsOf(vnode).node as object,
    };
  } else {
    throw new Error(`[Askr] Unknown element type: ${String(type)}`);
  }
}
