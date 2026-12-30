import type { RenderContext } from './reconcile';
import type { Owner } from '../reactive/owner';
/**
 * The rendered tree: the renderer's record of what each child slot produced
 * and where its DOM lives. It is the only owner of DOM position.
 *
 * A component, fragment, or function child has no DOM of its own; its DOM is
 * its children's. A multi-node result therefore needs no wrapper element and
 * no marker comments: its nodes are found by walking its children, and the
 * insertion point after it by walking its following siblings.
 *
 * Lifetimes are not tracked here. A node points at the Owner that holds its
 * lifetime (a component instance, a binding, a function child's
 * computation); the Owner tree is the only lifetime authority.
 */

import type { Props } from '../../common/props';
import type { ComponentInstance } from '../component/instance';
import type { Computation } from '../reactive/graph';
import {
  COMPONENT,
  ELEMENT,
  FRAGMENT,
  FUNCTION,
  NATIVE,
  TEXT,
  type Key,
  type Place,
} from '../view/children';
import type { ListenerMap } from './events';
import type {
  HydrationCursor,
  HydrationOptions,
  WaitingPart,
} from './hydration';
import type { PortalPart } from '../../common/portal';

export { COMPONENT, FRAGMENT, NATIVE, TEXT, type Key };
export const HOST = ELEMENT;
export const DYNAMIC = FUNCTION;
export const ROOT = 5;

interface Base {
  parent: Parent | null;
  key: Key | undefined;
  /**
   * Position among the parent's children when last committed. Only a hint:
   * every read checks it, so a stale value (after a rollback) costs a scan.
   */
  index?: number;
  /** Where the child was written; identifies it while it has no key. */
  place?: Place;
}

export interface HostNode extends Base {
  kind: typeof HOST;
  el: Element;
  tag: string;
  props: Props;
  children: RNode[];
  /** Fine-grained prop bindings; each is owned by `owner`. */
  bindings: Map<string, Computation<void>> | null;
  listeners: ListenerMap | null;
  /** Component whose render produced this element. */
  owner: ComponentInstance | null;
  /**
   * Adopted server markup whose hydration is skipped or deferred
   * (`data-skip-hydrate`): props and children wait for activation.
   */
  dormant?: {
    owner: Owner | null;
    ns: string | null;
    /** How activation treats server markup (strictness, mismatch reports). */
    options: HydrationOptions;
    /** Whether it is content of a portal's writers. */
    portal: boolean;
    release(node: HostNode): void;
  } | null;
}

export interface TextNode extends Base {
  kind: typeof TEXT;
  node: Text;
  text: string;
}

/** A DOM node supplied directly as a child; adopted as-is. */
export interface NativeNode extends Base {
  kind: typeof NATIVE;
  node: Node;
}

export interface ComponentNode extends Base {
  kind: typeof COMPONENT;
  instance: ComponentInstance;
  children: RNode[];
  /** Server portal output kept until a deferred writer hydrates. */
  deferredHydration?: {
    cursor: HydrationCursor;
    container: Node;
    waiting: readonly WaitingPart[];
    writers: () => readonly PortalPart[];
    resume(ctx: RenderContext, node: ComponentNode, output: unknown): void;
  } | null;
}

export interface FragmentNode extends Base {
  kind: typeof FRAGMENT;
  children: RNode[];
}

export interface DynamicNode extends Base {
  kind: typeof DYNAMIC;
  fn: () => unknown;
  instance: ComponentInstance;
  /** Reads `fn()`; owns the content it renders. */
  computation: Computation<unknown>;
  children: RNode[];
  depth: number;
}

export interface RootNode {
  kind: typeof ROOT;
  el: Element;
  children: RNode[];
  parent: null;
  key: undefined;
  /** Existing node the root's content is inserted before, if any. */
  tail: Node | null;
}

export type RNode =
  | HostNode
  | TextNode
  | NativeNode
  | ComponentNode
  | FragmentNode
  | DynamicNode;

export type Parent =
  | HostNode
  | ComponentNode
  | FragmentNode
  | DynamicNode
  | RootNode;

/** Parents whose children are DOM children of one element. */
export function isContainer(parent: Parent): parent is HostNode | RootNode {
  return parent.kind === HOST || parent.kind === ROOT;
}

/**
 * The node that holds `el`'s children: `el` itself, except for an HTML
 * `<template>`, whose children the parser puts in its `content`. A template in
 * SVG or MathML has none and is an ordinary element. Every read or write of a
 * host's child nodes goes through this.
 */
export function contentOf(el: Element): Element {
  // A `content` fragment has all of `ParentNode`, which is what callers use.
  return el.localName === 'template'
    ? (((el as HTMLTemplateElement).content as unknown as Element) ?? el)
    : el;
}

/** `contentOf` for a host, which asks the element only when it may matter. */
export function hostContent(node: HostNode): Element {
  // The tag can be in upper case.
  return node.tag.length === 8 ? contentOf(node.el) : node.el;
}

/**
 * The document new children of `node` are created in, where its siblings use
 * `inherited`. A template's belong to an inert one, where images do not load
 * and custom elements do not upgrade.
 */
export function childDocument(node: HostNode, inherited: Document): Document {
  const content = hostContent(node);
  return content === node.el ? inherited : content.ownerDocument;
}

/** The document for what a later update renders into `holder`. */
export function documentOf(holder: Element): Document {
  const owner = holder.ownerDocument;
  if (owner === document || owner.defaultView) return document;
  // Another document without a window is not a template's.
  return holder.getRootNode({ composed: true }).nodeType === 11
    ? owner
    : document;
}

export function containerElement(parent: HostNode | RootNode): Element {
  return parent.kind === HOST ? hostContent(parent) : parent.el;
}

/** The element that directly contains `parent`'s DOM. */
export function containerOf(parent: Parent): Element {
  for (let p: Parent | null = parent; p; p = p.parent) {
    if (isContainer(p)) return containerElement(p);
  }
  throw new Error('[Askr] Rendered node is not attached to a container.');
}

export function firstDom(node: RNode): Node | null {
  const pending: RNode[] = [node];
  while (pending.length) {
    const current = pending.pop()!;
    switch (current.kind) {
      case HOST:
        return current.el;
      case TEXT:
      case NATIVE:
        return current.node;
      default:
        for (let i = current.children.length - 1; i >= 0; i--) {
          pending.push(current.children[i]);
        }
    }
  }
  return null;
}

export function collectDom(node: RNode, out: Node[] = []): Node[] {
  const pending: RNode[] = [node];
  while (pending.length) {
    const current = pending.pop()!;
    switch (current.kind) {
      case HOST:
        out.push(current.el);
        break;
      case TEXT:
      case NATIVE:
        out.push(current.node);
        break;
      default:
        for (let i = current.children.length - 1; i >= 0; i--) {
          pending.push(current.children[i]);
        }
    }
  }
  return out;
}

/**
 * The DOM node that content at the end of `parent` must be inserted before:
 * null for an element's children, otherwise the first DOM after `parent`.
 */
export function endOf(parent: Parent): Node | null {
  if (parent.kind === ROOT) {
    return parent.tail?.parentNode === parent.el ? parent.tail : null;
  }
  if (isContainer(parent)) return null;
  // Without DOM of its own, `parent` sits where its nearest DOM neighbour is.
  return firstDom(parent) === null
    ? domPositionOf(parent)
    : nextDomAfter(parent);
}

/** The first DOM node after `node`'s own DOM within its container. */
export function nextDomAfter(node: RNode): Node | null {
  let current: RNode = node;
  for (let parent = current.parent; parent; parent = current.parent) {
    const siblings = parent.children;
    const hint = current.index;
    const position =
      hint !== undefined && siblings[hint] === current
        ? hint
        : siblings.indexOf(current);
    for (let i = position + 1; i < siblings.length; i++) {
      const dom = firstDom(siblings[i]);
      if (dom) return dom;
    }
    if (parent.kind === ROOT) {
      return parent.tail?.parentNode === parent.el ? parent.tail : null;
    }
    if (isContainer(parent)) return null;
    current = parent;
  }
  return null;
}

/**
 * The last DOM node of `node`, or null when it has none. Undefined when it
 * holds server output the tree does not track yet, so its end is unknown.
 */
function lastDom(node: RNode): Node | null | undefined {
  const pending: RNode[] = [node];
  while (pending.length) {
    const current = pending.pop()!;
    switch (current.kind) {
      case HOST:
        return current.el;
      case TEXT:
      case NATIVE:
        return current.node;
      default:
        if (current.kind === COMPONENT && current.deferredHydration) {
          return undefined;
        }
        for (const child of current.children) pending.push(child);
    }
  }
  return null;
}

/**
 * `nextDomAfter` for a node without DOM of its own, searching both ways at
 * once. Many empty siblings that fill one by one each find the one filled
 * before them, instead of walking all the empty ones that follow.
 */
function domPositionOf(node: RNode): Node | null {
  const container = containerOf(node.parent!);
  let current: RNode = node;
  for (let parent = current.parent; parent; parent = current.parent) {
    const siblings = parent.children;
    const hint = current.index;
    const position =
      hint !== undefined && siblings[hint] === current
        ? hint
        : siblings.indexOf(current);
    let before = position - 1;
    let after = position + 1;
    while (before >= 0 || after < siblings.length) {
      if (after < siblings.length) {
        const dom = firstDom(siblings[after++]);
        if (dom) return dom;
      }
      if (before >= 0) {
        const dom = lastDom(siblings[before--]);
        if (dom === undefined) before = -1;
        else if (dom && dom.parentNode === container) return dom.nextSibling;
      }
    }
    if (parent.kind === ROOT) {
      return parent.tail?.parentNode === parent.el ? parent.tail : null;
    }
    if (isContainer(parent)) return null;
    current = parent;
  }
  return null;
}

/**
 * Whether `node` comes before `target` in the document. It may render no DOM
 * of its own, so it stands before the first node that follows it.
 */
export function isBefore(node: RNode, target: Node): boolean {
  const container = containerOf(node.parent!);
  // The child of that element which holds the target, if one does.
  let child = target;
  while (child.parentNode && child.parentNode !== container) {
    child = child.parentNode;
  }
  const following = Node.DOCUMENT_POSITION_FOLLOWING;
  if (!child.parentNode) {
    return (container.compareDocumentPosition(target) & following) !== 0;
  }
  const next = nextDomAfter(node);
  return (
    !!next &&
    (next === child || (next.compareDocumentPosition(child) & following) !== 0)
  );
}
