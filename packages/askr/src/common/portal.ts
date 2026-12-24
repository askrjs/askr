/**
 * Internal marker used to defer server portal host output until all writes in
 * the current render root are known.
 *
 * @internal
 */
export const SSR_PORTAL_HOST = Symbol.for('askr.ssr-portal-host');
export const SSR_PORTAL_ANCHOR = Symbol.for('askr.ssr-portal-anchor');

export interface PortalWriterOwner {
  readonly parent: PortalWriterOwner | null;
  readonly ownedIndex: number;
}

/**
 * Run when committed children change order. A portal with several writers
 * listens, since it shows them in the order they stand in.
 */
export const reorderListeners = new Set<() => void>();

/**
 * Set on a host's list of content to its own portal's listener, which has no
 * need to hear that the list is now in the order it asked for.
 */
export const OWN_ORDER = Symbol('askr.portal-order');

/**
 * Server nodes kept for a writer that waits to be activated, each with that
 * writer's anchor, which stands inside the boundary to activate, or null when
 * no comment says which boundary that is.
 */
export const heldContent = new WeakMap<Node, Comment | null>();

/** Elements left to hydrate later because they stand below the fold. */
export const belowFold = new WeakSet<Element>();

/** The comment a server render leaves when it rendered nested portal content. */
export const SSR_NESTED_PORTALS = 'askr-nested-portals';

/** A writer as hydration matches it against the server's range. */
export interface PortalPart {
  readonly id: number;
  /** The server's comment where the writer stands, if it found one. */
  readonly anchor?: Comment;
}

export const PORTAL_CYCLE_MESSAGE =
  '[Askr] Portal content renders its own host, directly or through another portal, without end.';

/** Compare writer positions in their owner trees, independent of activation order. */
export function comparePortalWriterOrder(
  left: PortalWriterOwner | null,
  right: PortalWriterOwner | null,
  leftSourceOrder?: number,
  rightSourceOrder?: number
): number {
  if (leftSourceOrder !== undefined && rightSourceOrder !== undefined) {
    return leftSourceOrder - rightSourceOrder;
  }
  const leftPath = portalWriterOrder(left);
  const rightPath = portalWriterOrder(right);
  const length = Math.min(leftPath.length, rightPath.length);
  for (let index = 0; index < length; index++) {
    if (leftPath[index] !== rightPath[index]) {
      return leftPath[index] - rightPath[index];
    }
  }
  return leftPath.length - rightPath.length;
}

function portalWriterOrder(owner: PortalWriterOwner | null): number[] {
  if (!owner) return [-1];
  const path: number[] = [];
  for (
    let current: PortalWriterOwner | null = owner;
    current;
    current = current.parent
  ) {
    path.push(current.ownedIndex);
  }
  return path.reverse();
}

const namedPortalHosts = new WeakSet<Function>();

export function markNamedPortalHost(host: Function): void {
  namedPortalHosts.add(host);
}

export function isNamedPortalHost(host: unknown): boolean {
  return typeof host === 'function' && namedPortalHosts.has(host);
}

const SSR_PORTAL_HOST_PREFIX = 'askr-portal:';
const SSR_PORTAL_ANCHOR_PREFIX = 'askr-portal-anchor:';

export function createSSRPortalHostToken(id: number): string {
  return `<!--${SSR_PORTAL_HOST_PREFIX}${id}-->`;
}

export function createSSRPortalAnchorToken(id: number | string): string {
  return `<!--${SSR_PORTAL_ANCHOR_PREFIX}${id}-->`;
}

/** Where a writer other than `<Portal>` stands, until its hosts are known. */
export const SSR_PORTAL_WRITER_TOKEN = /<!--askr-portal-writer:([^>]*)-->/g;

export function createSSRPortalWriterToken(key: string): string {
  return `<!--askr-portal-writer:${key}-->`;
}

/** `<Portal>` writers are named by number, other writers are not. */
export function isNamedKey(key: string): boolean {
  return /(^|\/)w\d+$/.test(key);
}

/** The name the server gave the content of the writer at `anchor`. */
export function portalKey(anchor: Comment): string {
  return anchor.data.slice(SSR_PORTAL_ANCHOR_PREFIX.length);
}

function isSSRPortalMarkerData(data: string, prefix: string): boolean {
  if (!data.startsWith(prefix)) {
    return false;
  }
  const id = data.slice(prefix.length);
  // A writer in a streamed patch also names the patch.
  if (prefix === SSR_PORTAL_ANCHOR_PREFIX) {
    // A writer in a streamed patch also names the patch.
    return /(^|\/)w?\d+$/.test(id);
  }
  return (
    id.length > 0 && Array.from(id).every((char) => char >= '0' && char <= '9')
  );
}

export function isSSRPortalHydrationAnchor(node: unknown): node is Comment {
  if (
    typeof node !== 'object' ||
    node === null ||
    (node as { nodeType?: number }).nodeType !== 8
  ) {
    return false;
  }
  const data = (node as { data?: unknown }).data;
  return (
    typeof data === 'string' &&
    (isSSRPortalMarkerData(data, SSR_PORTAL_HOST_PREFIX) ||
      isSSRPortalMarkerData(data, SSR_PORTAL_ANCHOR_PREFIX))
  );
}

export function isSSRPortalWriterAnchor(node: unknown): node is Comment {
  return (
    isSSRPortalHydrationAnchor(node) &&
    node.data.startsWith(SSR_PORTAL_ANCHOR_PREFIX)
  );
}

/**
 * Whether the server rendered what portal content wrote. Its render leaves a
 * comment then; without it hydration has no such content to look for.
 */
export function rendersNestedPortals(root: Node): boolean {
  for (let node = root.lastChild; node; node = node.previousSibling) {
    if (node.nodeType === 8 && (node as Comment).data === SSR_NESTED_PORTALS) {
      return true;
    }
  }
  return false;
}
