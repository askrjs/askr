/**
 * Child-list reconciliation.
 *
 * Matches a new list of child descriptors against a parent's committed
 * children (by key; else by type at the same JSX place, in order, and then by
 * type among the children whose place the new render no longer has), asks the node kinds to patch
 * matches and create the rest, and records one operation that removes
 * departed children and places the remaining ones with a single
 * longest-increasing-subsequence move pass.
 *
 * This module knows lists, not node kinds: creating, patching, and releasing
 * a node go through the `NodeKinds` in the render context.
 */

import { OWN_ORDER, reorderListeners } from '../../common/portal';
import { isProductionEnvironment } from '../../common/env';
import { STATIC_CHILDREN } from '../../common/jsx';
import { logger } from '../../common/logger';
import { ComponentInstance } from '../component/instance';
import type { Owner } from '../reactive/owner';
import {
  ELEMENT,
  FRAGMENT,
  TEXT,
  PLACE_RADIX,
  describeChildren,
  descriptorType,
  hasPlace,
  normalizeChildren,
  type ChildDescriptor,
  type Key,
  type Place,
} from '../view/children';
import { CommitMutationError, type Pass } from './pass';
import { elementNamespace } from './node-context';
import {
  COMPONENT,
  HOST,
  ROOT,
  NATIVE,
  collectDom,
  containerOf,
  hostContent,
  endOf,
  firstDom,
  type Parent,
  type RNode,
} from './tree';
import { reportTeardown } from './teardown';
import type {
  HydrationCursor,
  isFormattingWhitespace,
  syncChildren,
  removeUnrenderedAttributes,
} from './hydration';
import type {
  deferDormantHost,
  renderComponent,
  takePart,
} from './node-hydration';

export interface HydrationDriver {
  isFormattingWhitespace: typeof isFormattingWhitespace;
  syncChildren: typeof syncChildren;
  removeUnrenderedAttributes: typeof removeUnrenderedAttributes;
  deferDormantHost: typeof deferDormantHost;
  renderComponent: typeof renderComponent;
  takePart: typeof takePart;
}

export interface NodeKinds {
  create(ctx: RenderContext, parent: Parent, child: ChildDescriptor): RNode;
  patch(ctx: RenderContext, node: RNode, child: ChildDescriptor): void;
  /** End the lifetimes a removed subtree owns (its DOM is already detached). */
  release(node: RNode, errors: unknown[]): void;
  /** A committed parent's child list is about to change in this pass. */
  listChanged?(ctx: RenderContext, parent: Parent): void;
}

export interface RenderContext {
  readonly pass: Pass;
  /** Owner of lifetimes created while rendering these children. */
  readonly owner: Owner | null;
  /** Namespace for new elements. */
  readonly ns: string | null;
  /** Document for new nodes; see {@link documentOf}. */
  readonly doc: Document;
  readonly nodes: NodeKinds;
  /** Set while hydrating: claims server nodes inside `container`. */
  readonly hydrate: {
    cursor: HydrationCursor;
    container: Node;
    driver: HydrationDriver;
  } | null;
}

declare const __ASKR_DEVELOPMENT_BUILD__: boolean;

const warnedMissingKeys = new WeakSet<Owner>();
const warnedPartialKeys = new WeakSet<Owner>();

/**
 * Warn (once per component, in development) about a dynamic array of more
 * than one element with no keys. Static JSX child lists are marked and only
 * searched for nested dynamic arrays.
 */
function warnMissingKeys(value: unknown, owner: Owner | null): void {
  if (!Array.isArray(value)) return;
  if ((value as { [STATIC_CHILDREN]?: boolean })[STATIC_CHILDREN] === true) {
    for (const item of value) warnMissingKeys(item, owner);
    return;
  }
  let keyed = 0;
  let unkeyed = 0;
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const vnode = item as { type?: unknown; key?: unknown };
    if (vnode.type === undefined) continue;
    if (vnode.key !== undefined && vnode.key !== null) keyed++;
    else unkeyed++;
  }
  if (keyed === 0 ? unkeyed < 2 : unkeyed === 0) return;
  let component: Owner | null = owner;
  while (component && !(component instanceof ComponentInstance)) {
    component = component.parent;
  }
  const key = component ?? warnedMissingKeysAnonymous;
  const warned = keyed === 0 ? warnedMissingKeys : warnedPartialKeys;
  if (warned.has(key)) return;
  warned.add(key);
  const name =
    (component as ComponentInstance | null)?.displayName || '<anonymous>';
  logger.warn(
    keyed === 0
      ? `Missing keys on dynamic lists in ${name}. Each child in a list should have a unique "key" prop.`
      : `Missing keys on some children of a dynamic list in ${name}: ${keyed} have a "key" prop and ${unkeyed} do not. Give every child in a list a unique "key" prop.`
  );
}

const warnedMissingKeysAnonymous = {} as Owner;

export function withOwner(
  ctx: RenderContext,
  owner: Owner | null
): RenderContext {
  return owner === ctx.owner
    ? ctx
    : {
        pass: ctx.pass,
        owner,
        ns: ctx.ns,
        doc: ctx.doc,
        nodes: ctx.nodes,
        hydrate: ctx.hydrate,
      };
}

/** The context for rendering inside an element; `ctx` itself when nothing differs. */
export function childContext(
  ctx: RenderContext,
  ns: string | null,
  hydrate: RenderContext['hydrate'],
  doc: Document
): RenderContext {
  return ns === ctx.ns && hydrate === ctx.hydrate && doc === ctx.doc
    ? ctx
    : { pass: ctx.pass, owner: ctx.owner, ns, doc, nodes: ctx.nodes, hydrate };
}

function typeOf(node: RNode): unknown {
  switch (node.kind) {
    case HOST:
      return node.tag;
    case COMPONENT:
      return node.instance.fn;
    case NATIVE:
      return node.node;
    default:
      return node.kind;
  }
}

function matches(node: RNode, child: ChildDescriptor): boolean {
  return node.kind === child.kind && typeOf(node) === descriptorType(child);
}

function createChild(
  ctx: RenderContext,
  parent: Parent,
  child: ChildDescriptor,
  index: number
): RNode {
  const node = ctx.nodes.create(ctx, parent, child);
  node.index = index;
  node.place = child.place;
  return node;
}

function appendFresh(el: Element, node: RNode): void {
  if (node.kind === HOST) el.appendChild(node.el);
  else if (node.kind === TEXT || node.kind === NATIVE)
    el.appendChild(node.node);
  else {
    for (const dom of collectDom(node)) el.appendChild(dom);
  }
}

/**
 * Reconcile `parent`'s children against `value`.
 *
 * With `fresh`, `parent` is new: its children are built and, for an element,
 * appended to it directly. Otherwise the committed list is replaced by an
 * operation. Returns the new child list.
 */
export function reconcileChildren(
  ctx: RenderContext,
  parent: Parent,
  value: unknown,
  fresh: boolean,
  /** A function child's value is structural output, not a list to key. */
  checkKeys = true
): RNode[] {
  if (checkKeys && __ASKR_DEVELOPMENT_BUILD__ && !isProductionEnvironment()) {
    warnMissingKeys(value, ctx.owner);
  }
  // Hydration needs the complete list even when it is empty: the server
  // may have left extra children that must be removed during commit.
  const next =
    fresh && !ctx.hydrate ? describeChildren(value) : normalizeChildren(value);
  if (!Array.isArray(next)) {
    if (!next) return [];
    const node = createChild(ctx, parent, next, 0);
    if (parent.kind === HOST) appendFresh(hostContent(parent), node);
    return [node];
  }
  if (fresh) {
    let seen: Set<Key> | undefined;
    let firstKey: Key | undefined;
    for (const child of next) {
      if (child.key === undefined) continue;
      if (firstKey === undefined) {
        firstKey = child.key;
        continue;
      }
      seen ??= new Set<Key>().add(firstKey);
      if (seen.has(child.key)) {
        throw new Error(
          `[Askr] Duplicate key ${String(child.key)} among siblings.`
        );
      }
      seen.add(child.key);
    }
    if (ctx.hydrate && ctx.hydrate.container === containerOf(parent)) {
      planHydration(ctx, parent, next);
    }
    const result: RNode[] = [];
    for (let i = 0; i < next.length; i++) {
      result.push(createChild(ctx, parent, next[i], i));
    }
    if (parent.kind === HOST) {
      const el = hostContent(parent);
      if (ctx.hydrate?.container === el) {
        ctx.pass.op(() =>
          ctx.hydrate!.driver.syncChildren(
            ctx.pass,
            el,
            result.flatMap((node) => collectDom(node)),
            null,
            ctx.hydrate!.cursor
          )
        );
      } else {
        for (const node of result) appendFresh(el, node);
      }
    }
    return result;
  }

  const previous = parent.children;
  // A committed list has unique keys. Exact positional matches therefore need
  // no key index, duplicate scan, or placement pass; uncertain lists fall
  // through to the general matcher and its duplicate-key validation.
  if (next.length === previous.length) {
    let samePositions = true;
    for (let i = 0; i < next.length; i++) {
      const child = next[i];
      const node = previous[i];
      if (
        child.key !== node.key ||
        !matches(node, child) ||
        (child.key === undefined && child.place !== (node.place ?? 0))
      ) {
        samePositions = false;
        break;
      }
    }
    if (samePositions) {
      for (let i = 0; i < next.length; i++) {
        ctx.nodes.patch(ctx, previous[i], next[i]);
      }
      return previous;
    }
  }
  const slot = ctx.pass.reserve();
  const sources = matchChildren(previous, next, value);
  const used = new Uint8Array(previous.length);
  const result: RNode[] = [];

  for (let i = 0; i < next.length; i++) {
    const child = next[i];
    const match = sources[i];
    if (match >= 0) {
      const node = previous[match];
      used[match] = 1;
      ctx.nodes.patch(ctx, node, child);
      if (child.key === undefined && child.place !== (node.place ?? 0)) {
        movePlace(ctx.pass, node, child.place);
      }
      result.push(node);
    } else {
      const node = ctx.nodes.create(ctx, parent, child);
      node.place = child.place;
      result.push(node);
    }
  }

  const removed = previous.filter((_, i) => !used[i]);
  // Matched children already recorded their own patches; no list write is needed.
  if (
    removed.length === 0 &&
    result.length === previous.length &&
    result.every((node, index) => node === previous[index])
  ) {
    return result;
  }
  const stable = longestIncreasingSubsequence(sources);
  const nodes = ctx.nodes;
  nodes.listChanged?.(ctx, parent);
  if (
    reorderListeners.size &&
    sources.some((source, i) => source >= 0 && !stable.has(i))
  ) {
    const own = (value as { [OWN_ORDER]?: unknown } | null)?.[OWN_ORDER];
    ctx.pass.after(() =>
      reorderListeners.forEach((listener) => {
        if (listener !== own) listener();
      })
    );
  }
  ctx.pass.fill(slot, () => {
    const positions: Array<{
      node: Node;
      parent: Node | null;
      next: Node | null;
    }> = [];
    const record = (node: Node) => {
      positions.push({ node, parent: node.parentNode, next: node.nextSibling });
    };
    ctx.pass.onReversibleCommit(
      () => {
        for (let index = positions.length - 1; index >= 0; index--) {
          const { node, parent, next } = positions[index];
          if (!parent) node.parentNode?.removeChild(node);
          else if (node.parentNode !== parent || node.nextSibling !== next) {
            parent.insertBefore(node, next);
          }
        }
        parent.children = previous;
      },
      () => {
        const errors: unknown[] = [];
        for (const node of removed) nodes.release(node, errors);
        reportTeardown(errors);
      }
    );
    try {
      placeChildren(parent, result, sources, stable, record);
      const departed: Node[] = [];
      for (const node of removed) {
        for (const dom of collectDom(node)) {
          record(dom);
          departed.push(dom);
        }
      }
      if (ownsEveryChild(parent, result, departed)) {
        // Every child of the host is being removed and none belongs to
        // anyone else, so one write replaces N removals.
        containerOf(parent).replaceChildren();
      } else {
        for (const dom of departed) dom.parentNode?.removeChild(dom);
      }
    } catch (error) {
      throw new CommitMutationError(error);
    }
    parent.children = result;
    for (let index = 0; index < result.length; index++) {
      const node = result[index];
      if (node.parent !== parent) node.parent = parent;
      // Retained siblings already have the right hint. Sparse changes need
      // to update only the moved or newly created nodes.
      if (sources[index] !== index) node.index = index;
    }
  });
  return result;
}

/**
 * A list of only elements and texts claims exactly one server node per child,
 * so the cursor can be given a plan that skips the server's extra nodes and
 * creates the client's extra ones. Components and other opaque children claim
 * an unknown number of nodes, so those lists are claimed greedily.
 */
function planHydration(
  ctx: RenderContext,
  parent: Parent,
  children: readonly ChildDescriptor[]
): void {
  if (parent.kind !== HOST && parent.kind !== ROOT) return;
  const expected: Array<{ tag: string; ns: string | null } | null> = [];
  if (!collectExpected(ctx, children, expected)) return;
  ctx.hydrate!.cursor.plan(ctx.hydrate!.container, expected);
}

/** Fragments claim in order like their parent, so they are flattened. */
function collectExpected(
  ctx: RenderContext,
  children: readonly ChildDescriptor[],
  out: Array<{ tag: string; ns: string | null } | null>
): boolean {
  for (const child of children) {
    if (child.kind === ELEMENT) {
      out.push({ tag: child.tag, ns: elementNamespace(child.tag, ctx.ns) });
    } else if (child.kind === TEXT && child.text !== '') {
      // A plan cannot tell this text from the whitespace between elements.
      if (ctx.hydrate!.driver.isFormattingWhitespace(child.text)) return false;
      out.push(null);
    } else if (child.kind === FRAGMENT) {
      if (!collectExpected(ctx, normalizeChildren(child.children), out)) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Whether `departed` is every node in `parent`'s element: the new list is
 * empty and no node (other code's, a tail, a sibling's) would be removed with
 * them.
 */
function ownsEveryChild(
  parent: Parent,
  result: readonly RNode[],
  departed: readonly Node[]
): boolean {
  if (result.length !== 0 || departed.length < 2) {
    return false;
  }
  let child = containerOf(parent).firstChild;
  for (const dom of departed) {
    if (child !== dom) return false;
    child = dom.nextSibling;
  }
  return child === null;
}

/** The outermost of `arrays` at or above `place`, or 0 when there is none. */
function arrayAbove(arrays: ReadonlySet<Place>, place: Place): Place {
  let found = 0;
  for (let at = Math.abs(place); at !== 0; at = Math.floor(at / PLACE_RADIX)) {
    if (arrays.has(at)) found = at;
  }
  return found;
}

/**
 * Match the unkeyed children left over below a place where a code-built array
 * is, or was. A component that filters or extends its children only at times
 * turns their JSX places into one shared place, and back.
 */
function matchBelowArrays(
  previous: readonly RNode[],
  next: readonly ChildDescriptor[],
  sources: Int32Array,
  used: Uint8Array
): void {
  const arrays = new Set<Place>();
  for (const node of previous) {
    const place = node.place ?? 0;
    if (node.key === undefined && place < 0) arrays.add(-place);
  }
  for (const child of next) {
    if (child.key === undefined && child.place < 0) arrays.add(-child.place);
  }
  if (!arrays.size) return;

  const below = new Map<Place, TypeBuckets>();
  for (let i = 0; i < previous.length; i++) {
    const node = previous[i];
    if (used[i] || node.key !== undefined) continue;
    const array = arrayAbove(arrays, node.place ?? 0);
    if (!array) continue;
    let buckets = below.get(array);
    if (!buckets) below.set(array, (buckets = new Map()));
    addTo(buckets, typeOf(node), i);
  }
  for (let i = 0; i < next.length; i++) {
    const child = next[i];
    if (sources[i] >= 0 || child.key !== undefined) continue;
    const array = arrayAbove(arrays, child.place);
    if (!array) continue;
    const match = takeFrom(below.get(array), descriptorType(child));
    if (match >= 0) {
      sources[i] = match;
      used[match] = 1;
    }
  }
}

function movePlace(pass: Pass, node: RNode, place: Place): void {
  pass.op(() => {
    const previous = node.place;
    pass.onReversibleCommit(() => {
      node.place = previous;
    });
    node.place = place;
  });
}

/** Previous positions of one type, taken in order. */
interface Bucket {
  at: number[];
  taken: number;
}

type TypeBuckets = Map<unknown, Bucket>;

function addTo(buckets: TypeBuckets, type: unknown, at: number): void {
  const bucket = buckets.get(type);
  if (bucket) bucket.at.push(at);
  else buckets.set(type, { at: [at], taken: 0 });
}

function takeFrom(buckets: TypeBuckets | undefined, type: unknown): number {
  const bucket = buckets?.get(type);
  return bucket && bucket.taken < bucket.at.length
    ? bucket.at[bucket.taken++]
    : -1;
}

/**
 * For each of `next`, the position in `previous` of the child it continues,
 * or -1. A child with a key continues the child with that key. A child without
 * one continues a child of its type at its own place. Where either render has
 * an array built by code, whose items JSX does not tell apart, the rest of
 * the children below that place are matched by type in order. Failing that, a
 * child continues one whose place `value` no longer has, so that it cannot take the node of a child
 * whose position is merely empty or filled by something else.
 */
function matchChildren(
  previous: readonly RNode[],
  next: readonly ChildDescriptor[],
  value: unknown
): Int32Array {
  let keyed: Map<Key, number> | null = null;
  let placed: Map<Place, TypeBuckets> | null = null;
  for (let i = 0; i < previous.length; i++) {
    const node = previous[i];
    if (node.key !== undefined) {
      (keyed ??= new Map()).set(node.key, i);
      continue;
    }
    const place = node.place ?? 0;
    let buckets: TypeBuckets | undefined = (placed ??= new Map()).get(place);
    if (!buckets) placed.set(place, (buckets = new Map()));
    addTo(buckets, typeOf(node), i);
  }

  const sources = new Int32Array(next.length).fill(-1);
  const used = new Uint8Array(previous.length);
  let seen: Set<Key> | null = null;
  let unmatched = false;
  for (let i = 0; i < next.length; i++) {
    const child = next[i];
    let match = -1;
    if (child.key !== undefined) {
      seen ??= new Set();
      if (seen.has(child.key)) {
        throw new Error(
          `[Askr] Duplicate key ${String(child.key)} among siblings.`
        );
      }
      seen.add(child.key);
      const at = keyed?.get(child.key);
      if (at !== undefined && matches(previous[at], child)) match = at;
    } else {
      match = takeFrom(placed?.get(child.place), descriptorType(child));
      if (match < 0) unmatched = true;
    }
    if (match >= 0) {
      sources[i] = match;
      used[match] = 1;
    }
  }
  if (!unmatched || !placed) return sources;

  matchBelowArrays(previous, next, sources, used);

  const moved: TypeBuckets = new Map();
  for (let i = 0; i < previous.length; i++) {
    const node = previous[i];
    if (used[i] || node.key !== undefined) continue;
    if (!hasPlace(value, Math.abs(node.place ?? 0))) {
      addTo(moved, typeOf(node), i);
    }
  }
  for (let i = 0; i < next.length; i++) {
    if (sources[i] >= 0 || next[i].key !== undefined) continue;
    sources[i] = takeFrom(moved, descriptorType(next[i]));
  }
  return sources;
}

// insertBefore detaches even a retained node, losing focus and selection.
// Keep the focused child in the stable subsequence and move conflicting
// siblings around it. Removed children still follow normal browser blur.
function keepFocusedChild(
  container: Element,
  children: RNode[],
  sources: Int32Array,
  stable: Set<number>
): void {
  if (!stable.size || stable.size === children.length) return;
  const active = (container.getRootNode() as Document | ShadowRoot)
    .activeElement;
  if (!active || active === container || !container.contains(active)) return;
  for (let i = 0; i < children.length; i++) {
    if (sources[i] < 0 || stable.has(i)) continue;
    if (!collectDom(children[i]).some((dom) => dom.contains(active))) continue;
    for (const j of stable) {
      const wasBefore = sources[j] < sources[i];
      if (wasBefore !== j < i) stable.delete(j);
    }
    stable.add(i);
    return;
  }
}

/**
 * Put `children`'s DOM in order, walking backwards from the end so every
 * insertion has a settled reference node. Reused children on the stable
 * subsequence stay where they are.
 */
function placeChildren(
  parent: Parent,
  children: RNode[],
  sources: Int32Array,
  stable: Set<number>,
  record: (node: Node) => void
): void {
  const container = containerOf(parent);
  keepFocusedChild(container, children, sources, stable);
  let next: Node | null = endOf(parent);
  for (let i = children.length - 1; i >= 0; i--) {
    const node = children[i];
    if (sources[i] >= 0 && stable.has(i)) {
      next = firstDom(node) ?? next;
      continue;
    }
    const nodes = collectDom(node);
    for (let j = nodes.length - 1; j >= 0; j--) {
      const dom = nodes[j];
      if (dom.parentNode !== container || dom.nextSibling !== next) {
        record(dom);
        container.insertBefore(dom, next);
      }
      next = dom;
    }
  }
}

/** Indices of a longest increasing run of `sources` values (ignoring -1). */
function longestIncreasingSubsequence(sources: Int32Array): Set<number> {
  const tails: number[] = [];
  const previous = new Int32Array(sources.length).fill(-1);
  for (let i = 0; i < sources.length; i++) {
    const value = sources[i];
    if (value < 0) continue;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sources[tails[mid]] < value) low = mid + 1;
      else high = mid;
    }
    if (low > 0) previous[i] = tails[low - 1];
    tails[low] = i;
  }
  const result = new Set<number>();
  for (
    let i = tails.length ? tails[tails.length - 1] : -1;
    i >= 0;
    i = previous[i]
  ) {
    result.add(i);
  }
  return result;
}
