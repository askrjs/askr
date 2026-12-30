/**
 * Portals: content written in one place and rendered at a host elsewhere.
 *
 * A channel tracks its writers. The host orders them by current source position.
 * Each writer's content commits to
 * its own record and renders at the host's position, owned by that writer, so
 * the content lives and dies with the writer and reads the writer's scopes.
 *
 * Each application root provides a default channel; `<Portal>` writes to it
 * and `<DefaultPortal>` (or the automatic host a root appends) renders it.
 */

import { ELEMENT_TYPE, Fragment, type JSXElement } from '../../common/jsx';
import { currentUpdate, recordUndo } from '../component/journal';
import {
  getRenderHost,
  getHydrationRenderHost,
  requireInstance,
  type ComponentInstance,
} from '../component/instance';
import { Owner, getOwner } from '../reactive/owner';
import { Signal, type Computation } from '../reactive/graph';
import { OWNED_TYPE } from '../view/children';
import { currentComponent, hookSlot } from './hooks';
import { relayErrors } from '../component/errors';
import {
  enclosingErrorBoundaries,
  holdUntilBoundaryRecovers,
  onCaughtDiscard,
  showsFallback,
} from './error-boundary';
import {
  DEFAULT_SSR_PORTAL_KEY,
  createSSRPortalHost,
  writeSSRPortal,
} from '../../common/ssr-portals';
import {
  comparePortalWriterOrder,
  PORTAL_CYCLE_MESSAGE,
  reorderListeners,
  OWN_ORDER,
  type PortalPart,
} from '../../common/portal';

interface Write {
  readonly owner: Owner | null;
  readonly id: number;
  readonly children: Signal<unknown>;
  /** See {@link PortalPart.anchor}. */
  anchor?: Comment;
}

export interface PortalChannel {
  /** The host orders writers by their current source position when it renders. */
  readonly writes: Signal<Set<Write>>;
  /**
   * Explicit hosts currently mounted, or discarded by an ErrorBoundary
   * fallback that has not recovered; the automatic host yields to them.
   */
  readonly explicitHosts: Signal<number>;
}

let nextWriteId = 0;

function createWrite(owner: Owner | null, children: unknown): Write {
  return {
    owner,
    id: ++nextWriteId,
    children: new Signal(children),
  };
}

export function createPortalChannel(): PortalChannel {
  return {
    writes: new Signal(new Set<Write>()),
    explicitHosts: new Signal(0),
  };
}

let outgoing: ReadonlySet<Owner> | null = null;

/**
 * Run `work`, which replaces everything under `owner`, with hosts leaving out
 * the portal content written there so far. The new tree would otherwise render
 * the outgoing content, and fail again with content that had failed.
 */
export function withoutPortalWritesUnder(owner: Owner, work: () => void): void {
  const previous = outgoing;
  const owners = new Set<Owner>();
  const pending = [owner];
  for (let next = pending.pop(); next; next = pending.pop()) {
    owners.add(next);
    for (const child of next.owned ?? []) if (child) pending.push(child);
  }
  outgoing = owners;
  try {
    work();
  } finally {
    outgoing = previous;
  }
}

function renderWrite(channel: PortalChannel): JSXElement[] {
  const host = currentComponent();
  const writes = channel.writes.read();
  const kept = [...writes].filter(
    (write) => !(write.owner && outgoing?.has(write.owner))
  );
  const list = kept.sort(compareWrites).map(
    (write) =>
      ({
        $$typeof: ELEMENT_TYPE,
        type: OWNED_TYPE,
        props: {
          owner: write.owner,
          children: {
            $$typeof: ELEMENT_TYPE,
            type: PortalLayer,
            props: { write, channel, host },
          },
        },
        key: `portal:${write.id}`,
      }) as unknown as JSXElement
  );
  return Object.assign(list, { [OWN_ORDER]: reorderers.get(channel) });
}

/**
 * One writer's content. It renders at the host, so a render failure unwinds
 * through the host's ancestors; the layer hands it to the writer's boundaries
 * first. Other failures reach those by ownership.
 */
function PortalLayer(props: {
  write: Write;
  channel: PortalChannel;
  host: ComponentInstance | null;
}): JSXElement | null {
  const instance = requireInstance('PortalLayer()');
  const slot = hookSlot(instance, 'portalLayer', () => ({ failed: false }));
  getHydrationRenderHost()?.adoptPart(
    instance,
    props.write.id,
    props.write.anchor
  );
  // Read before returning, so that a later write renders the layer again.
  const children = props.write.children.read();
  relayErrors(
    instance,
    props.write.owner,
    props.host,
    () => {
      slot.failed = true;
    },
    // The host's render may be discarded with this layer in it, leaving
    // nothing to hear the writer's next content.
    () => noteFailure(props.channel, props.host)
  );
  if (slot.failed) {
    // The boundary that accepted normally removes the writer. If the writer
    // survives, the next render tries its content again.
    slot.failed = false;
    return null;
  }
  // A fragment, so that a function child stays a child.
  return {
    $$typeof: ELEMENT_TYPE,
    type: Fragment,
    props: { children },
    key: null,
  } as unknown as JSXElement;
}

/**
 * Channels whose content failed with no boundary of its writer to take it, each
 * with the updates that were placing a host it failed in.
 */
const failedChannels = new WeakMap<PortalChannel, Set<WeakRef<Computation>>>();

/**
 * A host that failed to mount was discarded with the update that placed it, so
 * that update has to run again.
 */
function noteFailure(
  channel: PortalChannel,
  host: ComponentInstance | null
): void {
  let updates = failedChannels.get(channel);
  if (!updates) failedChannels.set(channel, (updates = new Set()));
  if (!host || host.mounted) return;
  const update = currentUpdate();
  // Weakly: the component that ran it may be removed before the next write.
  if (update) updates.add(new WeakRef(update));
}

/** A host inside its own portal's content would render that content again. */
function refuseCycle(channel: PortalChannel): void {
  let node = (currentComponent() as ViewOwner | null)?.view;
  for (; node; node = node.parent) {
    const instance = node.instance;
    if (instance?.fn === PortalLayer && instance.props.channel === channel) {
      throw new Error(PORTAL_CYCLE_MESSAGE);
    }
  }
}

/** Record `children` as `channel`'s content once the current render commits. */
function writeChannel(
  channel: PortalChannel,
  children: unknown,
  /** Written by `<Portal>`, whose anchor the server always wrote. */
  portal = false
): void {
  if (writeSSRPortal(ssrKey(channel), children as never, getOwner())) return;
  const instance = currentComponent();
  if (!instance) {
    let write = imperativeWriters.get(channel);
    if (!write) {
      write = createWrite(null, children);
      imperativeWriters.set(channel, write);
      addWrite(channel, write);
    } else {
      writeContent(channel, write, children);
    }
    return;
  }
  if (instance.server) return;
  let owned = writers.get(instance);
  if (!owned) writers.set(instance, (owned = new Map()));
  let write = owned.get(channel);
  const created = !write;
  const previousChildren = write?.children.peek();
  if (!write) {
    write = createWrite(instance, children);
    let anchor = anchors.get(instance);
    if (!anchor) {
      anchor = getHydrationRenderHost()?.claimWriterAnchor(portal);
      if (anchor) anchors.set(instance, anchor);
    }
    write.anchor = anchor;
    owned.set(channel, write);
  }
  const record = write;
  const apply = () => {
    addWrite(channel, record);
    writeContent(channel, record, children);
  };
  if (getHydrationRenderHost()) {
    apply();
    recordUndo(() => {
      if (created) {
        removeWrite(channel, record);
        owned!.delete(channel);
      } else {
        record.children.write(previousChildren);
      }
    });
  }
  if (created) {
    instance.onCleanup(() => {
      owned!.delete(channel);
      removeWrite(channel, record);
    });
  }
  instance.onCommitSync(() => {
    apply();
  });
}

const writers = new WeakMap<Owner, Map<PortalChannel, Write>>();
/** A component's one anchor, which names its content in every portal. */
const anchors = new WeakMap<Owner, Comment>();
const imperativeWriters = new WeakMap<PortalChannel, Write>();
function addWrite(channel: PortalChannel, write: Write): void {
  const writes = channel.writes.peek();
  if (writes.has(write)) return;
  writes.add(write);
  channel.writes.write(writes, true);
  watchOrder(channel);
}

function writeContent(
  channel: PortalChannel,
  write: Write,
  children: unknown
): void {
  write.children.write(children);
  wakeHosts(channel);
}

/**
 * After content failed, render the hosts again at the next change: a host
 * whose render was discarded may not be subscribed to what changed. The
 * automatic host then reads only the count of explicit hosts.
 */
function wakeHosts(channel: PortalChannel): void {
  const updates = failedChannels.get(channel);
  if (!updates) return;
  failedChannels.delete(channel);
  channel.explicitHosts.write(channel.explicitHosts.peek(), true);
  channel.writes.write(channel.writes.peek(), true);
  for (const reference of updates) {
    const update = reference.deref();
    // The discard can leave it marked stale, and then it is not queued again.
    update?.deferRetry();
    update?.invalidate();
  }
}

const reorderers = new WeakMap<PortalChannel, () => void>();

/** With several writers, a change in their order renders the hosts again. */
function watchOrder(channel: PortalChannel): void {
  let reorder = reorderers.get(channel);
  if (!reorder) {
    reorder = () => channel.writes.write(channel.writes.peek(), true);
    reorderers.set(channel, reorder);
  }
  if (channel.writes.peek().size > 1) reorderListeners.add(reorder);
  else reorderListeners.delete(reorder);
}

/** Source order: by place in the rendered tree, whatever elements are between. */
function compareWrites(left: Write, right: Write): number {
  const leftPosition = sourcePosition(left.owner);
  const rightPosition = sourcePosition(right.owner);
  if (leftPosition && rightPosition) {
    if (leftPosition.root === rightPosition.root) {
      const length = Math.min(
        leftPosition.path.length,
        rightPosition.path.length
      );
      for (let index = 0; index < length; index++) {
        if (leftPosition.path[index] !== rightPosition.path[index]) {
          return leftPosition.path[index] - rightPosition.path[index];
        }
      }
      if (leftPosition.path.length !== rightPosition.path.length) {
        return leftPosition.path.length - rightPosition.path.length;
      }
    } else if (leftPosition.root.contains(rightPosition.root)) {
      return againstNestedRoot(left.owner, rightPosition.root);
    } else if (rightPosition.root.contains(leftPosition.root)) {
      return -againstNestedRoot(right.owner, leftPosition.root);
    } else {
      const relation = leftPosition.root.compareDocumentPosition(
        rightPosition.root
      );
      if (relation & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (relation & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    }
  }
  return comparePortalWriterOrder(left.owner, right.owner);
}

/** Order of a writer and a root nested inside the writer's own root. */
function againstNestedRoot(owner: Owner | null, inner: Element): number {
  return getRenderHost()?.isBefore(owner as ComponentInstance, inner) ? -1 : 1;
}

function sourcePosition(
  owner: Owner | null
): { root: Element; path: number[] } | null {
  if (!owner || typeof Node === 'undefined') return null;
  let node = (owner as Owner & { view?: RenderTreeNode }).view;
  const path: number[] = [];
  while (node?.parent) {
    const parent = node.parent;
    if ('children' in parent && Array.isArray(parent.children)) {
      const index = node.index;
      if (index !== undefined && parent.children[index] === node) {
        path.unshift(index);
      } else {
        // A first render's hosts read the root's list before it is attached.
        const found = parent.children.indexOf(node);
        path.unshift(found < 0 ? (index ?? -1) : found);
      }
    }
    node = parent;
  }
  return node?.el instanceof Element ? { root: node.el, path } : null;
}

type ViewOwner = { view?: RenderTreeNode | null };

interface RenderTreeNode {
  readonly instance?: { fn: unknown; props: { channel?: unknown } };
  readonly index?: number;
  readonly parent?: RenderTreeNode | null;
  readonly children?: readonly RenderTreeNode[];
  readonly el?: Element;
}

function removeWrite(channel: PortalChannel, write: Write): void {
  const writes = channel.writes.peek();
  if (!writes.delete(write)) return;
  channel.writes.write(writes, true);
  watchOrder(channel);
  wakeHosts(channel);
}

// ---------------------------------------------------------------------------
// Named portals

/** A named portal: render it as a component for the host; `.render()` writes. */
export interface Portal<T = unknown> {
  (): unknown;
  render(props: { children?: T }): null;
}

export function definePortal<T = unknown>(): Portal<T> {
  const channel = createPortalChannel();
  function PortalHost(): JSXElement | JSXElement[] | null {
    const ssr = createSSRPortalHost(channel, false);
    if (ssr) return ssr;
    refuseCycle(channel);
    if (deferWhileHydrating(channel, false)) return null;
    return renderWrite(channel);
  }
  PortalHost.render = (props: { children?: T }): null => {
    writeChannel(channel, props.children);
    return null;
  };
  portalChannels.set(PortalHost, channel);
  return PortalHost as Portal<T>;
}

const portalChannels = new WeakMap<object, PortalChannel>();

/** The channel behind a portal created by {@link definePortal}. */
export function channelOf(portal: object): PortalChannel | undefined {
  return portalChannels.get(portal);
}

// ---------------------------------------------------------------------------
// The default portal

const DEFAULT_CHANNEL = Symbol('askr.default-portal');
let fallbackChannel: PortalChannel | null = null;
let fallbackAdoptable = false;
const rootChannels = new Map<Element, PortalChannel>();

/** Give everything rendered under `owner` its own default portal. */
export function provideDefaultPortal(
  owner: Owner,
  root?: Element
): PortalChannel {
  const channel =
    root && rootChannels.size === 0 && fallbackAdoptable && fallbackChannel
      ? fallbackChannel
      : createPortalChannel();
  if (root) {
    rootChannels.set(root, channel);
    fallbackChannel = null;
    fallbackAdoptable = false;
    owner.onCleanup(() => {
      if (rootChannels.get(root) === channel) rootChannels.delete(root);
    });
  }
  owner.setContext(DEFAULT_CHANNEL, channel);
  return channel;
}

/** Server renders collect default-portal writes under one key. */
function ssrKey(channel: PortalChannel): object {
  return channel === serverDefaultChannel ? DEFAULT_SSR_PORTAL_KEY : channel;
}

const serverDefaultChannel = createPortalChannel();

function defaultChannel(): PortalChannel {
  if (currentComponent()?.server) return serverDefaultChannel;
  const provided = getOwner()?.lookup(DEFAULT_CHANNEL) as
    | PortalChannel
    | undefined;
  if (provided) return provided;
  let connected: PortalChannel | null = null;
  for (const [root, channel] of rootChannels) {
    if (!root.isConnected) continue;
    if (connected) {
      fallbackAdoptable = false;
      return fallbackChannel ?? (fallbackChannel = createPortalChannel());
    }
    connected = channel;
  }
  if (connected) return connected;
  fallbackAdoptable = rootChannels.size === 0;
  return fallbackChannel ?? (fallbackChannel = createPortalChannel());
}

export interface PortalProps {
  children?: unknown;
}

/** Write `children` to the default portal. */
export function Portal(props: PortalProps): null {
  writeChannel(defaultChannel(), props.children, true);
  return null;
}

/** Render the default portal's content here. */
export function DefaultPortal(props?: {
  __askrAutoDefaultPortal?: boolean;
}): JSXElement | JSXElement[] | null {
  const automatic = props?.__askrAutoDefaultPortal === true;
  if (currentComponent()?.server) {
    return createSSRPortalHost(DEFAULT_SSR_PORTAL_KEY, automatic);
  }
  const channel = defaultChannel();
  refuseCycle(channel);
  if (automatic) {
    // The automatic host renders only while no explicit host is mounted.
    if (channel.explicitHosts.read() > 0) return null;
    if (deferWhileHydrating(channel, true)) return null;
    return renderWrite(channel);
  }
  const instance = currentComponent();
  if (instance && !instance.server && !explicitHosts.has(instance)) {
    explicitHosts.add(instance);
    channel.explicitHosts.write(channel.explicitHosts.peek() + 1);
    // The count is released with the host's lifetime, not after its commit
    // task: a host can be unmounted in the flush that mounted it, before
    // post-commit work runs. A discarded render undoes the count instead.
    let counted = true;
    // A boundary already showing its fallback did not discard this host: the
    // host is part of that fallback.
    const boundaries = enclosingErrorBoundaries(instance).filter(
      (boundary) => !showsFallback(boundary)
    );
    const release = () =>
      channel.explicitHosts.write(channel.explicitHosts.peek() - 1);
    recordUndo(() => {
      counted = false;
      explicitHosts.delete(instance);
      release();
      // A host that failed to mount is undone before its boundary catches.
      onCaughtDiscard(boundaries, () => {
        channel.explicitHosts.write(channel.explicitHosts.peek() + 1);
        // An error outside the boundary can still discard its catch.
        let held = true;
        const drop = () => {
          if (!held) return;
          held = false;
          release();
        };
        recordUndo(drop);
        if (!holdUntilBoundaryRecovers(boundaries, drop)) drop();
      });
    });
    instance.onCleanup(() => {
      if (!counted) return;
      counted = false;
      // A host that a boundary fallback discarded keeps the content off the
      // automatic host until the boundary recovers.
      if (!holdUntilBoundaryRecovers(boundaries, release)) release();
    });
  }
  if (deferWhileHydrating(channel, true)) return null;
  return renderWrite(channel);
}

const explicitHosts = new WeakSet<Owner>();

/** While hydrating, a host renders after the writers: true when it must wait. */
function deferWhileHydrating(
  channel: PortalChannel,
  defaultHost: boolean
): boolean {
  const instance = currentComponent();
  if (instance?.mounted !== false) return false;
  const writers = (): PortalPart[] =>
    [...channel.writes.peek()]
      .sort(compareWrites)
      .map((write) => ({ id: write.id, anchor: write.anchor }));
  return (
    getHydrationRenderHost()?.deferHydration(instance, writers, defaultHost) ??
    false
  );
}

/** `DefaultPortal.render()` writes to the default portal, like `<Portal>`. */
DefaultPortal.render = (props: PortalProps): null => {
  writeChannel(defaultChannel(), props.children);
  return null;
};

/** Test isolation: forget the fallback default portal. */
export function resetDefaultPortal(): void {
  fallbackChannel = null;
  fallbackAdoptable = false;
}
