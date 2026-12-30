/** Dormant and deferred node adoption participate in the existing Pass journal. */
import {
  belowFold,
  heldContent,
  portalKey,
  type PortalPart,
} from '../../common/portal';
import { isFragmentType } from '../../common/jsx';
import type { Props } from '../../common/props';
import { reportUncaughtErrorLater } from '../../common/report-error';
import {
  withHydrationRenderHost,
  type ComponentInstance,
} from '../component/instance';
import { clarifyRenderError } from '../component/errors';
import { NATIVE, normalizeChildren } from '../view/children';
import { CommitMutationError, type Pass } from './pass';
import {
  DEFAULT_HYDRATION_OPTIONS,
  HydrationCursor,
  removeUnrenderedAttributes,
  focusedElement,
  restoreFocus,
  writesThroughContent,
  isFormattingWhitespace,
  syncChildren,
  type WaitingPart,
} from './hydration';
import { isDangerousInnerHTMLPayload } from './prop-values';
import { applyInitialProps, applyTrailingProps, attachRef } from './props';
import {
  reconcileChildren,
  withOwner,
  type NodeKinds,
  type HydrationDriver,
  type RenderContext,
} from './reconcile';
import {
  COMPONENT,
  collectDom,
  nextDomAfter,
  type HostNode,
  type ComponentNode,
  type RNode,
  hostContent,
  childDocument,
  documentOf,
} from './tree';
import { childNamespace } from './node-context';

const SKIP_HYDRATE = 'data-skip-hydrate';
const dormantHosts = new WeakMap<Element, HostNode>();

/** Defer an adopted host while retaining rollback in the owning Pass. */
export function deferDormantHost(
  ctx: RenderContext,
  node: HostNode,
  ns: string | null
): boolean {
  const adopted = node.el;
  if (!adopted.hasAttribute(SKIP_HYDRATE)) return false;
  if (hydrateAtOnce(ctx, adopted)) return false;
  ctx.pass.hasDormantHost ||= mayRenderComponents(node.props.children);
  node.dormant = {
    owner: ctx.owner,
    ns,
    options: ctx.hydrate?.cursor.options ?? DEFAULT_HYDRATION_OPTIONS,
    portal: !!ctx.hydrate?.cursor.portal,
    release: forgetDormantHost,
  };
  ctx.pass.op(() => {
    const previous = dormantHosts.get(adopted);
    ctx.pass.onReversibleCommit(() => {
      if (previous) dormantHosts.set(adopted, previous);
      else dormantHosts.delete(adopted);
    });
    dormantHosts.set(adopted, node);
  });
  return true;
}

/**
 * Take an element below the fold into this pass after all, when a writer in it
 * has content that writes to a portal.
 */
function hydrateAtOnce(ctx: RenderContext, element: Element): boolean {
  const options = ctx.hydrate?.cursor.options;
  if (
    !options?.nestedPortals ||
    !options.root ||
    !belowFold.has(element) ||
    !writesThroughContent(options.root, element, options)
  ) {
    return false;
  }
  // Removed now: the hosts that render in this pass take it as hydrated.
  const restore = () => element.setAttribute(SKIP_HYDRATE, 'true');
  element.removeAttribute(SKIP_HYDRATE);
  ctx.pass.onDiscard(restore);
  ctx.pass.op(() => ctx.pass.onReversibleCommit(restore));
  return true;
}

/** Whether a writer could come from these children. */
function mayRenderComponents(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(mayRenderComponents);
  if (typeof value === 'function') return true;
  if (!value || typeof value !== 'object') return false;
  const { type, props } = value as { type?: unknown; props?: Props };
  return typeof type === 'string' || isFragmentType(type)
    ? mayRenderComponents(props?.children)
    : true;
}

export function forgetDormantHost(node: HostNode): void {
  if (!node.dormant) return;
  dormantHosts.delete(node.el);
  const { root } = node.dormant.options;
  if (root) settleHeldContent(root as Element);
}

/** The dormant host adopted for `el`, if it has not been activated. */
export function dormantHostFor(el: Element): HostNode | null {
  const node = dormantHosts.get(el);
  return node?.dormant ? node : null;
}

/**
 * Hydrate a dormant host in place: claim its server children, then apply
 * its props, listeners, and ref. The marker is removed when the pass
 * commits, so a failed activation leaves it for a retry.
 */
export function activateDormantHost(
  pass: Pass,
  node: HostNode,
  nodes: NodeKinds
): void {
  const dormant = node.dormant!;
  const el = node.el;
  const cursor = new HydrationCursor(null, undefined, dormant.options);
  cursor.portal = dormant.portal;
  const ctx: RenderContext = {
    pass,
    owner: dormant.owner,
    ns: dormant.ns,
    doc: childDocument(node, documentOf(el)),
    nodes,
    hydrate: {
      cursor,
      container: hostContent(node),
      driver: hydrationDriver,
    },
  };
  const props = node.props;
  // A portal host in here may have writers that wait elsewhere.
  const { root } = dormant.options;
  pass.hasDormantHost ||= !!root && anyMayStillWrite(root as Element, el);
  applyInitialProps(pass, node, true);
  if (!isDangerousInnerHTMLPayload(props.dangerouslySetInnerHTML)) {
    const children = reconcileChildren(
      { ...ctx, ns: childNamespace(node.tag, dormant.ns) },
      node,
      props.children,
      true
    );
    node.children = children;
    cursor.runDeferred();
    pass.onDiscard(() => {
      node.children = [];
    });
  }
  applyTrailingProps(pass, node, props, true, true);
  attachRef(pass, node, undefined);
  pass.op(() => {
    pass.onReversibleCommit(() => {
      node.dormant = dormant;
      dormantHosts.set(el, node);
    });
    try {
      removeUnrenderedAttributes(
        el,
        props,
        dormant.options.strict,
        (attributes) => {
          pass.onReversibleCommit(() => {
            for (const attribute of attributes) {
              el.setAttributeNode(attribute);
            }
          });
        }
      );
    } catch (error) {
      throw new CommitMutationError(error);
    }
    node.dormant = null;
    dormantHosts.delete(el);
  });
}

/** The component rendering now while its root hydrates. */
let hydratingRender: { ctx: RenderContext; node: ComponentNode } | null = null;

export function renderComponent(
  ctx: RenderContext,
  node: ComponentNode,
  renderInstance: (
    ctx: RenderContext,
    node: ComponentNode,
    fresh: boolean
  ) => RNode[]
): unknown {
  const previous = hydratingRender;
  hydratingRender = ctx.hydrate ? { ctx, node } : null;
  try {
    node.instance.hydrationResourceKeys = ctx.hydrate
      ? ctx.hydrate.cursor.claimResourceSlots(ctx.hydrate.container)
      : null;
    return withHydrationRenderHost(
      {
        claimWriterAnchor,
        adoptPart,
        deferHydration: (instance, writers, defaultHost) =>
          deferComponentHydration(
            instance,
            writers,
            renderInstance,
            defaultHost
          ),
      },
      () => node.instance.render((undo) => ctx.pass.onDiscard(undo))
    );
  } finally {
    node.instance.hydrationResourceKeys = null;
    hydratingRender = previous;
  }
}

/** The component whose deferred render is running. */
let replaying: ComponentInstance | null = null;
/** The cursor that each writer's layer claims its own server nodes with. */
const parts = new WeakMap<ComponentInstance, HydrationCursor>();

export function claimWriterAnchor(portal: boolean): Comment | undefined {
  const { cursor, container } = hydratingRender?.ctx.hydrate ?? {};
  return cursor?.claimAnchor(container!, portal);
}

/** Where the server's nodes are told apart, `instance` claims its own. */
export function adoptPart(instance: ComponentInstance, id: number): void {
  const part = hydratingRender?.ctx.hydrate?.cursor.assigned?.get(id);
  if (part) parts.set(instance, part);
}

export function takePart(
  instance: ComponentInstance
): HydrationCursor | undefined {
  const part = parts.get(instance);
  parts.delete(instance);
  return part;
}

/**
 * A portal host renders after its ancestors' frames are gone: hand its failure
 * to the boundary that would have caught it, which renders after the commit.
 */
function deliverPast(node: ComponentNode, error: unknown): boolean {
  for (let at = node.parent; at; at = at.parent) {
    if (at.kind === COMPONENT && at.instance.boundary?.(error, true)) {
      at.instance.computation.invalidate();
      return true;
    }
  }
  return false;
}

/**
 * Leave a portal host's content until the rest of its root has rendered, so
 * that every writer is known, then render it over the server range reserved at
 * its position. Returns false when the component must render now.
 */
export function deferComponentHydration(
  instance: ComponentInstance,
  writers: () => readonly PortalPart[],
  renderInstance: (
    ctx: RenderContext,
    node: ComponentNode,
    fresh: boolean
  ) => RNode[],
  defaultHost: boolean
): boolean {
  const active = hydratingRender;
  if (!active || active.node.instance !== instance) return false;
  if (replaying === instance) return false;
  const { ctx, node } = active;
  const { container, cursor: outer } = ctx.hydrate!;
  const take = outer.reserveHost(container, writers);
  let range: HydrationCursor | null = null;
  let taken = new Set<object>();
  const render = () => {
    const cursor = range ?? outer.claimingNothing(container);
    taken = cursor.assignParts(container, writers);
    const previous = replaying;
    const mark = ctx.pass.mark();
    replaying = instance;
    try {
      renderInstance(
        { ...ctx, hydrate: { cursor, container, driver: hydrationDriver } },
        node,
        true
      );
    } catch (caught) {
      const error = clarifyRenderError(caught);
      for (const failure of ctx.pass.rewind(mark)) {
        reportUncaughtErrorLater(failure);
      }
      if (!deliverPast(node, error)) throw error;
      range?.expectRebuild(container);
      node.children = [];
    } finally {
      replaying = previous;
    }
  };
  const hydrate = (): void => {
    if (instance.disposed) return;
    render();
    // A host with nothing yet takes its turn again, before the queue's later
    // renders add more writers: with one, the server content is that writer's.
    if (!node.children.length) outer.deferred.push(() => void adoptAdded());
    // Portal content that hydrates from here on may still write here.
    outer.settling.push(() => adoptAdded());
    outer.finishing.push(keepWaiting);
  };
  // Portal content that renders later may still write here.
  const renderStale = (): void => {
    if (instance.disposed || !instance.computation.stale) return;
    range ??= take();
    render();
  };
  outer.deferred.push(() => {
    if (instance.disposed) return;
    range = take();
    if (!outer.options.nestedPortals) {
      render();
      if (!keepWaiting() && !node.children.length) {
        outer.deferred.push(renderStale);
      }
      return;
    }
    // Without a server range, the automatic host may have to yield to an
    // explicit one that portal content has yet to render.
    if (!range && defaultHost) outer.finishing.push(hydrate);
    else hydrate();
  });

  // What a writer below the fold wrote stays until that writer writes. Content
  // that another host shows may be what stands below the fold.
  const keepWaiting = (): boolean => {
    if (instance.disposed) return false;
    const waiting = ctx.pass.hasDormantHost
      ? (range ?? outer).waitingParts(
          container,
          taken,
          writers().length,
          defaultHost
        )
      : [];
    for (const { nodes, anchor } of waiting) {
      for (const dom of nodes) heldContent.set(dom, anchor);
    }
    if (waiting.length) {
      holdFor(outer.options.root ?? container, node);
      node.children = withWaiting(node, node.children, waiting, writers());
      node.deferredHydration = {
        cursor: outer.claimingNothing(container),
        container,
        waiting,
        writers,
        resume: hydrateDeferredComponent,
      };
    }
    return waiting.length > 0;
  };

  /**
   * Mount the writers that portal content added since this host rendered, each
   * over its server content, and keep those it has.
   */
  const adoptAdded = (): boolean => {
    if (instance.disposed || !instance.computation.stale) return false;
    if (!node.children.length) {
      range ??= take();
      render();
      return true;
    }
    const cursor = range ?? outer.claimingNothing(container);
    taken = cursor.assignParts(container, writers);
    const inner = {
      ...ctx,
      hydrate: { cursor, container, driver: hydrationDriver },
    };
    const previous = replaying;
    replaying = instance;
    try {
      const output = normalizeChildren(
        renderComponent(inner, node, renderInstance)
      );
      // Server nodes kept for waiting writers are not the render's.
      const had = new Map<unknown, RNode>();
      for (const child of node.children) {
        if (child.kind !== NATIVE) had.set(child.key, child);
      }
      // A host that now shows less updates as any other does.
      if (output.filter((child) => had.has(child.key)).length < had.size) {
        instance.computation.invalidate();
        return false;
      }
      const owned = withOwner(inner, instance);
      const children = output.map((child, index) => {
        const added =
          had.get(child.key) ?? ctx.nodes.create(owned, node, child);
        added.index = index;
        return added;
      });
      const waiting = node.deferredHydration?.waiting;
      node.children = waiting
        ? withWaiting(node, children, waiting, writers())
        : children;
    } finally {
      replaying = previous;
    }
    return true;
  };
  return true;
}

/** Per root: the hosts that show content of writers that wait. */
const holders = new WeakMap<Node, Set<ComponentNode>>();

function holdFor(root: Node, node: ComponentNode): void {
  const hosts = holders.get(root) ?? new Set();
  holders.set(root, hosts.add(node));
}

/** Where the hosts under `root` show content of writers that wait. */
export function heldContainers(root: Node): Element[] {
  return Array.from(holders.get(root) ?? []).flatMap(
    (node) => (node.deferredHydration?.container as Element) ?? []
  );
}

/**
 * A boundary under `root` was activated or unmounted: the hosts render again,
 * and drop what no writer can come for.
 */
export function settleHeldContent(root: Element): void {
  for (const node of holders.get(root) ?? []) {
    if (node.instance.disposed) holders.get(root)!.delete(node);
    else node.instance.computation.invalidate();
  }
}

/** Whether a writer may still come from `element`, which waits. */
function mayStillWrite(element: Element): boolean {
  const host = dormantHosts.get(element);
  return !!host && mayRenderComponents(host.props.children);
}

/** Whether a writer may still come from an element under `root`. */
function anyMayStillWrite(root: Element, except?: Element): boolean {
  return Array.from(root.querySelectorAll(`[${SKIP_HYDRATE}]`)).some(
    (element) => element !== except && mayStillWrite(element)
  );
}

/**
 * Whether to activate `boundary` at once: a host under `root` shows content
 * that no comment names or places, and no writer of it has come. Such content
 * is not left to wait, since nothing tells whose it is.
 */
export function awaitsWriter(root: Element, boundary: Element): boolean {
  return (
    mayStillWrite(boundary) &&
    Array.from(holders.get(root) ?? []).some(
      (node) =>
        !node.instance.disposed &&
        node.deferredHydration?.waiting.some((part) => !part.anchor)
    )
  );
}

/** `children` with each waiting part where the server had it. */
function withWaiting(
  parent: ComponentNode,
  children: readonly RNode[],
  waiting: readonly WaitingPart[],
  writers: readonly PortalPart[]
): RNode[] {
  const names = new Map<unknown, string>();
  for (const { id, anchor } of writers) {
    if (anchor) names.set(`portal:${id}`, portalKey(anchor));
  }
  const result = [...children];
  for (const part of waiting) {
    if (part.away) continue;
    let at = result.findIndex(
      (child) => child.kind !== NATIVE && part.later.has(names.get(child.key)!)
    );
    if (at < 0) at = result.length;
    result.splice(
      at,
      0,
      ...part.nodes.map((dom) => ({
        kind: NATIVE as typeof NATIVE,
        parent,
        key: undefined,
        node: dom,
      }))
    );
  }
  return result;
}

/**
 * Render a host that still shows the content of writers below the fold: one
 * that has written claims its own, and the rest stays.
 */
export function hydrateDeferredComponent(
  ctx: RenderContext,
  node: ComponentNode,
  output: unknown
): void {
  const deferred = node.deferredHydration!;
  const { container } = deferred;
  const root = deferred.cursor.options.root as Element;
  // A host in the content claimed here may have writers that wait as well.
  ctx.pass.hasDormantHost ||= anyMayStillWrite(root);
  const previous = node.children;
  const writers = deferred.writers();
  const cursor = deferred.cursor.claimingNothing(container);
  cursor.portal = true;
  cursor.assigned = new Map();
  const waiting: WaitingPart[] = [];
  let agree: boolean | undefined;
  for (const part of deferred.waiting) {
    const writer =
      part.key === null
        ? writers[0]
        : writers.find(
            ({ anchor }) => anchor && portalKey(anchor) === part.key
          );
    if (writer) {
      for (const dom of part.nodes) heldContent.delete(dom);
      // Writers that are not the server's would take each other's content.
      agree ??= cursor.writersAgree();
      if (!agree || (part.key === null && writers.length > 1)) continue;
      // Streamed content left with the boundary's activation: claim it from
      // a fragment, unless another host has.
      if (part.away) {
        if (part.nodes.some((dom) => dom.parentNode)) continue;
        container.ownerDocument!.createDocumentFragment().append(...part.nodes);
      }
      cursor.assigned.set(
        writer.id,
        cursor.claimingFrom(
          container,
          part.nodes[0],
          part.nodes[part.nodes.length - 1].nextSibling
        )
      );
    } else if (
      part.anchor
        ? // Once its boundary is active, no writer takes it under this name.
          part.anchor.isConnected &&
          part.anchor.parentElement!.closest(`[${SKIP_HYDRATE}]`)
        : anyMayStillWrite(root)
    ) {
      waiting.push(part);
    } else if (!part.anchor) {
      for (const dom of part.nodes) cursor.reportRemoved(dom);
    }
  }
  // The waiting nodes are no child of the render: reconcile without them.
  const waitingNodes = new Set<Node>(
    deferred.waiting.flatMap((part) => (part.away ? [] : part.nodes))
  );
  node.children = previous.filter(
    (child) => child.kind !== NATIVE || !waitingNodes.has(child.node)
  );
  let reconciled: RNode[];
  try {
    reconciled = reconcileChildren(
      withOwner(
        { ...ctx, hydrate: { cursor, container, driver: hydrationDriver } },
        node.instance
      ),
      node,
      output,
      false
    );
  } finally {
    node.children = previous;
  }
  const next = withWaiting(node, reconciled, waiting, writers);
  cursor.runDeferred();
  const after = nextDomAfter(node);
  const focused = focusedElement(container);
  ctx.pass.op(() => {
    const previousDom = Array.from(container.childNodes);
    ctx.pass.onReversibleCommit(() => {
      try {
        restoreNodeChildren(container, previousDom);
      } finally {
        node.children = previous;
        node.deferredHydration = deferred;
      }
    });
    const retained = new Set(next.flatMap((child) => collectDom(child)));
    try {
      for (const child of previous) {
        for (const dom of collectDom(child)) {
          if (!retained.has(dom)) dom.parentNode?.removeChild(dom);
        }
      }
      let before = after;
      for (let index = next.length - 1; index >= 0; index--) {
        const doms = collectDom(next[index]);
        for (let item = doms.length - 1; item >= 0; item--) {
          const dom = doms[item];
          // The server's comments stay beside their content, where writers
          // that are yet to come look for their anchors.
          let following = dom.nextSibling;
          while (
            deferred.cursor.options.nestedPortals &&
            following !== before &&
            following?.nodeType === 8
          ) {
            following = following.nextSibling;
          }
          if (dom.parentNode !== container || following !== before) {
            container.insertBefore(dom, before);
          }
          before = dom;
        }
      }
    } catch (error) {
      throw new CommitMutationError(error);
    }
    restoreFocus(focused);
    node.children = next;
    node.deferredHydration = waiting.length ? { ...deferred, waiting } : null;
  });
  ctx.pass.markRendered(node.instance);
}

function restoreNodeChildren(container: Node, previous: readonly Node[]): void {
  for (let index = 0; index < previous.length; index += 1) {
    const current = container.childNodes[index] ?? null;
    if (current !== previous[index])
      container.insertBefore(previous[index], current);
  }
  while (container.childNodes.length > previous.length) {
    container.removeChild(container.lastChild!);
  }
}

export const hydrationDriver: HydrationDriver = {
  deferDormantHost,
  isFormattingWhitespace,
  removeUnrenderedAttributes,
  syncChildren,
  renderComponent,
  takePart,
};
