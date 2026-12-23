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
import { recordUndo } from '../component/journal';
import { getRenderHost, requireInstance } from '../component/instance';
import { Owner, getOwner } from '../reactive/owner';
import { Signal } from '../reactive/graph';
import { OWNED_TYPE } from '../view/children';
import { currentComponent, hookSlot } from './hooks';
import { relayErrors } from '../component/errors';
import {
  holdUntilBoundaryRecovers,
  nearestErrorBoundary,
} from './error-boundary';
import {
  DEFAULT_SSR_PORTAL_KEY,
  createSSRPortalHost,
  writeSSRPortal,
} from '../../common/ssr-portals';
import { comparePortalWriterOrder } from '../../common/portal';

interface Write {
  readonly owner: Owner | null;
  readonly id: number;
  readonly children: Signal<unknown>;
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

function renderWrite(writes: ReadonlySet<Write>): JSXElement[] {
  const kept = [...writes].filter(
    (write) => !(write.owner && outgoing?.has(write.owner))
  );
  return kept.sort(compareWrites).map(
    (write) =>
      ({
        $$typeof: ELEMENT_TYPE,
        type: OWNED_TYPE,
        props: {
          owner: write.owner,
          children: {
            $$typeof: ELEMENT_TYPE,
            type: PortalLayer,
            props: { write },
          },
        },
        key: `portal:${write.id}`,
      }) as unknown as JSXElement
  );
}

/**
 * One writer's content. It renders at the host, so a render failure unwinds
 * through the host's ancestors; the layer hands it to the writer's boundaries
 * first. Other failures reach those by ownership.
 */
function PortalLayer(props: { write: Write }): JSXElement | null {
  const instance = requireInstance('PortalLayer()');
  const slot = hookSlot(instance, 'portalLayer', () => ({ failed: false }));
  // Read before returning, so that a later write renders the layer again.
  const children = props.write.children.read();
  relayErrors(instance, props.write.owner, () => {
    slot.failed = true;
  });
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

/** Record `children` as `channel`'s content once the current render commits. */
function writeChannel(channel: PortalChannel, children: unknown): void {
  if (writeSSRPortal(ssrKey(channel), children as never, getOwner())) return;
  const instance = currentComponent();
  if (!instance) {
    let write = imperativeWriters.get(channel);
    if (!write) {
      write = createWrite(null, children);
      imperativeWriters.set(channel, write);
      addWrite(channel, write);
    } else {
      write.children.write(children);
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
    owned.set(channel, write);
  }
  const record = write;
  const apply = () => {
    addWrite(channel, record);
    record.children.write(children);
  };
  if (getRenderHost()?.isHydrating()) {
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
const imperativeWriters = new WeakMap<PortalChannel, Write>();
function addWrite(channel: PortalChannel, write: Write): void {
  const writes = channel.writes.peek();
  if (writes.has(write)) return;
  writes.add(write);
  channel.writes.write(writes, true);
}

function compareWrites(left: Write, right: Write): number {
  const leftPosition = sourcePosition(left.owner);
  const rightPosition = sourcePosition(right.owner);
  if (leftPosition && rightPosition) {
    if (leftPosition.container === rightPosition.container) {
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
    } else {
      const relation = leftPosition.container.compareDocumentPosition(
        rightPosition.container
      );
      if (relation & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (relation & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    }
  }
  return comparePortalWriterOrder(left.owner, right.owner);
}

function sourcePosition(
  owner: Owner | null
): { container: Element; path: number[] } | null {
  if (!owner || typeof Node === 'undefined') return null;
  let node = (owner as Owner & { view?: RenderTreeNode }).view;
  const path: number[] = [];
  while (node?.parent) {
    const parent = node.parent;
    if ('children' in parent && Array.isArray(parent.children)) {
      const index = node.index;
      path.unshift(
        index !== undefined && parent.children[index] === node
          ? index
          : parent.children.indexOf(node)
      );
    }
    if ('el' in parent && parent.el instanceof Element) {
      return { container: parent.el, path };
    }
    node = parent;
  }
  return null;
}

interface RenderTreeNode {
  readonly index?: number;
  readonly parent?: RenderTreeNode | null;
  readonly children?: readonly RenderTreeNode[];
  readonly el?: Element;
}

function removeWrite(channel: PortalChannel, write: Write): void {
  const writes = channel.writes.peek();
  if (writes.delete(write)) channel.writes.write(writes, true);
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
    deferWhileHydrating();
    return renderWrite(channel.writes.read());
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
  writeChannel(defaultChannel(), props.children);
  return null;
}

/** Render the default portal's content here. */
export function DefaultPortal(props?: {
  __askrAutoDefaultPortal?: boolean;
}): JSXElement | JSXElement[] | null {
  const automatic = props?.__askrAutoDefaultPortal === true;
  if (currentComponent()?.server) {
    return createSSRPortalHost(DEFAULT_SSR_PORTAL_KEY, automatic, true);
  }
  const channel = defaultChannel();
  if (automatic) {
    // The automatic host renders only while no explicit host is mounted.
    if (channel.explicitHosts.read() > 0) return null;
    deferWhileHydrating();
    return renderWrite(channel.writes.read());
  }
  const instance = currentComponent();
  if (instance && !instance.server && !explicitHosts.has(instance)) {
    explicitHosts.add(instance);
    channel.explicitHosts.write(channel.explicitHosts.peek() + 1);
    // The count is released with the host's lifetime, not after its commit
    // task: a host can be unmounted in the flush that mounted it, before
    // post-commit work runs. A discarded render undoes the count instead.
    let counted = true;
    recordUndo(() => {
      counted = false;
      explicitHosts.delete(instance);
      channel.explicitHosts.write(channel.explicitHosts.peek() - 1);
    });
    const boundary = nearestErrorBoundary(instance);
    instance.onCleanup(() => {
      if (!counted) return;
      counted = false;
      const release = () =>
        channel.explicitHosts.write(channel.explicitHosts.peek() - 1);
      // A host that a boundary fallback discarded keeps the content off the
      // automatic host until the boundary recovers.
      if (!boundary || !holdUntilBoundaryRecovers(boundary, release)) {
        release();
      }
    });
  }
  deferWhileHydrating();
  return renderWrite(channel.writes.read());
}

const explicitHosts = new WeakSet<Owner>();

/** A host rendered before its content: claim the server content later. */
function deferWhileHydrating(): void {
  const instance = currentComponent();
  if (instance?.mounted === false) getRenderHost()?.deferHydration(instance);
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
