import { state } from '@askrjs/askr';
import type { CompositePlacement } from './virtual-composite';

/**
 * Keyboard order of composite items.
 *
 * Items claim an index while they render, which is the only order a server
 * knows. Render order is not page order: an item wrapped in caller markup can
 * render after its siblings, and a retained item does not render at all. Once
 * items are mounted, the index of each one is its position in the document.
 *
 * Virtualized items take their index from their row and pass no handle here.
 */
export type CompositeOrderHandle = {
  placement: CompositePlacement;
  /** Renders the item again so its attributes pick up a new position. */
  invalidate: () => void;
  /** Tells a group that keeps its own item state that positions changed. */
  onReorder?: () => void;
};

type OrderedItem = {
  node: HTMLElement;
  metadata: { index: number };
};

type OrderedCollection = {
  items(): ReadonlyArray<OrderedItem>;
};

/** Must be called on every render of the item, like any other state. */
export function createCompositeOrderHandle(
  placement: CompositePlacement,
  onReorder?: () => void
): CompositeOrderHandle {
  const version = state(0);
  version();
  return {
    placement,
    invalidate: () => version.set((current) => current + 1),
    onReorder,
  };
}

const handles = new WeakMap<object, CompositeOrderHandle>();
const queued = new WeakSet<OrderedCollection>();
const revisions = new WeakMap<OrderedCollection, number>();

/** Positions are updated in place, so observers compare this instead. */
export function compositeOrderRevision(collection: OrderedCollection): number {
  return revisions.get(collection) ?? 0;
}

/** A disabled `<fieldset>` disables the form controls inside it. */
export function isDisabledByFieldset(node: HTMLElement): boolean {
  return (
    node.matches(':disabled') && node.closest('fieldset[disabled]') !== null
  );
}

export function setCompositeOrderHandle(
  metadata: object,
  handle: CompositeOrderHandle | undefined
): void {
  if (handle) handles.set(metadata, handle);
  else handles.delete(metadata);
}

function follows(previous: Node, next: Node): boolean {
  return Boolean(
    previous.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING
  );
}

/**
 * Returns the items in page order. Checking the current positions is linear;
 * they are only sorted when they turn out to be wrong.
 */
function inPageOrder(items: OrderedItem[]): OrderedItem[] {
  const slots = Array.from<OrderedItem | undefined>({ length: items.length });
  let ordered = true;
  for (const item of items) {
    const { index } = item.metadata;
    if (index < 0 || index >= items.length || slots[index]) {
      ordered = false;
      break;
    }
    slots[index] = item;
  }
  for (let index = 1; ordered && index < slots.length; index += 1) {
    ordered = follows(slots[index - 1]!.node, slots[index]!.node);
  }
  if (ordered) return slots as OrderedItem[];
  return items.sort((left, right) => (follows(left.node, right.node) ? -1 : 1));
}

function applyPageOrder(
  collection: OrderedCollection,
  notify: () => void
): void {
  const items: OrderedItem[] = [];
  for (const item of collection.items()) {
    if (!handles.has(item.metadata)) return;
    if (item.node.isConnected) items.push(item);
  }

  const ordered = inPageOrder(items);
  let moved = false;
  ordered.forEach((item, position) => {
    const { placement } = handles.get(item.metadata)!;
    placement.order = position;
    placement.index = position;
    if (item.metadata.index === position) return;
    item.metadata.index = position;
    moved = true;
  });
  if (!moved) return;
  revisions.set(collection, compositeOrderRevision(collection) + 1);

  // Every item renders again, not only those that moved: the tab stop can
  // change with them, and a wrapped item does not render with its group.
  const reordered = new Set<() => void>();
  for (const item of ordered) {
    const handle = handles.get(item.metadata)!;
    handle.invalidate();
    if (handle.onReorder) reordered.add(handle.onReorder);
  }
  notify();
  for (const onReorder of reordered) onReorder();
}

/** Checks a collection's positions once after the current batch of refs. */
export function scheduleCompositeOrder(
  collection: OrderedCollection,
  notify: () => void
): void {
  if (queued.has(collection)) return;
  queued.add(collection);
  queueMicrotask(() => {
    queued.delete(collection);
    applyPageOrder(collection, notify);
  });
}
