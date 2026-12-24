/**
 * Server portals: hosts write a token that is replaced by the final content
 * written to their portal once the render root completes, so host and
 * writer order does not matter.
 */

import type { RenderableChild } from './vnode';
import type { SSRPortalState, SSRPortalWrite } from './render-context';
import { ELEMENT_TYPE, type JSXElement } from './jsx';
import { getActiveRenderContext } from './render-context';
import { createSSRPortalHostToken, SSR_PORTAL_HOST } from './portal';

const DEFAULT_SSR_PORTAL_KEY = {};
const IMPERATIVE_WRITER = {};

/**
 * Where a write or a host stands, for ordering writers as their places in the
 * page do: write numbers, and for what portal content wrote, the positions of
 * the host and of the writer that rendered it.
 */
export type SSRPortalPosition = ReadonlyArray<number | SSRPortalPosition>;

// Beside the render context, which is part of the public types.
const positions = new WeakMap<object, SSRPortalPosition>();

/** Renders of a streamed patch whose boundary an explicit host stands before. */
const hostsBefore = new WeakSet<object>();

/**
 * The default portal's explicit host stands before what `context` renders, so
 * content written at the render's own host is ordered before its writers.
 */
function setHostStandsBefore(context: object): void {
  hostsBefore.add(context);
}

/** Whether an explicit default host stands before where `context` renders now. */
function hasHostBefore(context: {
  ssrPortals: SSRPortalState;
}): boolean {
  return (
    hostsBefore.has(context) ||
    !!context.ssrPortals.slots
      .get(DEFAULT_SSR_PORTAL_KEY)
      ?.hosts.some((host) => !host.automatic)
  );
}

/** The portal content rendering now; server rendering is synchronous. */
let rendering: {
  state: SSRPortalState;
  position: () => SSRPortalPosition;
} | null = null;

/** The position of the content that `state`'s render is in, if it is in any. */
function contentPosition(state: SSRPortalState): SSRPortalPosition | undefined {
  return rendering?.state === state ? rendering.position() : undefined;
}

/** Where portal content wrote `write`, or undefined for one in the tree. */
function nestedWritePosition(
  write: SSRPortalWrite
): SSRPortalPosition | undefined {
  return positions.get(write);
}

/** Run `render` as portal content standing where `position` says. */
function atPortalPosition<T>(
  state: SSRPortalState,
  position: () => SSRPortalPosition,
  render: () => T
): T {
  const previous = rendering;
  rendering = { state, position };
  try {
    return render();
  } finally {
    rendering = previous;
  }
}

function getSSRPortalSlot(key: object) {
  const context = getActiveRenderContext();
  if (context?.mode !== 'ssr') {
    return null;
  }

  let slot = context.ssrPortals.slots.get(key);
  if (!slot) {
    slot = {
      hasValue: false,
      value: undefined,
      writers: new Map(),
      hosts: [],
    };
    context.ssrPortals.slots.set(key, slot);
  }
  return { context, slot };
}

function createSSRPortalHost(
  key: object,
  automatic: boolean
): JSXElement | null {
  const current = getSSRPortalSlot(key);
  if (!current) {
    return null;
  }

  const state = current.context.ssrPortals;
  const id = state.nextHostId++;
  const token = createSSRPortalHostToken(id);
  const host = { token, automatic };
  // After the writers so far and before the next one.
  // A patch's own host stands for the one before its boundary.
  const first =
    automatic &&
    key === DEFAULT_SSR_PORTAL_KEY &&
    hostsBefore.has(current.context);
  positions.set(host, [
    ...(contentPosition(state) ?? []),
    first ? -0.5 : state.nextWriteOrder - 0.5,
    id,
  ]);
  current.slot.hosts.push(host);
  return {
    $$typeof: ELEMENT_TYPE,
    type: SSR_PORTAL_HOST,
    props: { token },
  } as unknown as JSXElement;
}

function writeSSRPortal(
  key: object,
  children: RenderableChild | undefined,
  owner?: unknown
): boolean {
  const current = getSSRPortalSlot(key);
  if (!current) {
    return false;
  }
  const writer = owner ?? IMPERATIVE_WRITER;
  const previous = current.slot.writers.get(writer);
  const entry: SSRPortalWrite = {
    owner: owner ?? null,
    value: children,
    order: previous?.order ?? current.context.ssrPortals.nextWriteOrder++,
  };
  const within = contentPosition(current.context.ssrPortals);
  if (within) positions.set(entry, [...within, entry.order]);
  current.slot.writers.set(writer, entry);
  current.slot.hasValue = true;
  current.slot.value = children;
  current.slot.owner = owner;
  return true;
}

export {
  DEFAULT_SSR_PORTAL_KEY,
  getSSRPortalSlot,
  createSSRPortalHost,
  writeSSRPortal,
  atPortalPosition,
  nestedWritePosition,
  hasHostBefore,
  setHostStandsBefore,
};

/** Where `host` stands. */
export function portalHostPosition(host: object): SSRPortalPosition {
  return positions.get(host)!;
}
