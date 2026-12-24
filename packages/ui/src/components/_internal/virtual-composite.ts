import { defineScope, readScope, Fragment, unwrap } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import { isJsxElement } from './jsx';

/** A getter-driven For can move retained nodes without rerendering the group.
 * Keep its owner subscribed to the list so it assigns fresh positions too. */
export function trackCompositeOrder(
  children: unknown,
  content?: unknown
): void {
  if (Array.isArray(children)) {
    for (const child of children) trackCompositeOrder(child, content);
    return;
  }
  if (!isJsxElement(children)) return;
  if (children.type === For) {
    const source = children.props.each;
    const list = typeof source === 'function' ? source() : source;
    // Store arrays track iteration independently of the array reference.
    if (Array.isArray(list) && unwrap(list) !== list) list.values();
    return;
  }
  // Opaque components own whether and when their children are rendered.
  if (
    typeof children.type === 'string' ||
    children.type === Fragment ||
    children.type === content
  ) {
    trackCompositeOrder(children.props.children, content);
  }
}

export type CompositePlacement = {
  index: number;
  setSize?: number;
  virtualIdentity?: string;
  claimIndex?: () => number;
  /** Position on the page, once mounted. */
  order?: number;
};

export type VirtualCompositeScopeValue = CompositePlacement & {
  identity: string;
  placementEnabled: boolean;
};

export const VirtualCompositeIdentityContext =
  defineScope<VirtualCompositeScopeValue | null>(null);
export const VirtualCompositeOwnerContext = defineScope(false);

export function readVirtualCompositeOwner(): boolean {
  return readScope(VirtualCompositeOwnerContext);
}

export function readVirtualCompositeIdentity(): string | null {
  const value = readScope(VirtualCompositeIdentityContext);
  return value?.identity ?? null;
}

export function extendVirtualCompositeIdentity(
  parent: string | null,
  kind: 'list-row' | 'table-cell',
  key: string,
  columnId?: string
): string {
  return JSON.stringify([parent, kind, key, columnId ?? null]);
}

export function readVirtualCompositePlacement(
  ownerIdentity?: string | null
): VirtualCompositeScopeValue | null {
  const placement = readScope(VirtualCompositeIdentityContext);
  return placement &&
    placement.placementEnabled &&
    placement.identity !== ownerIdentity
    ? placement
    : null;
}

export function claimVirtualCompositePlacement(
  placement: CompositePlacement,
  claimIndex: () => number,
  ownerIdentity?: string | null
): CompositePlacement | null {
  const scopedPlacement = readVirtualCompositePlacement(ownerIdentity);
  if (scopedPlacement && 'identity' in scopedPlacement) {
    placement.virtualIdentity = scopedPlacement.identity;
    placement.order = undefined;
  } else if (placement.virtualIdentity !== undefined) {
    placement.index = -1;
    placement.setSize = undefined;
    placement.virtualIdentity = undefined;
  }
  // A fresh group render gets a new index allocator. Retained keyed items
  // participate in its order too. A local item update keeps its previous slot.
  if (
    !scopedPlacement &&
    (placement.index < 0 || placement.claimIndex !== claimIndex)
  ) {
    placement.index = claimIndex();
    placement.claimIndex = claimIndex;
  }
  // The position on the page replaces the render order once it is known.
  if (!scopedPlacement && placement.order !== undefined) {
    placement.index = placement.order;
  }
  return scopedPlacement;
}

export function resolveVirtualCompositePlacement(
  node: HTMLElement
): CompositePlacement | null {
  const listRow = node.closest<HTMLElement>(
    '[data-slot="virtual-list-row"][data-index]'
  );
  if (listRow) {
    if (listRow.dataset.askrVirtualComposite !== 'true') return null;
    const index = Number(listRow.dataset.index);
    const setSize = Number(listRow.getAttribute('aria-setsize'));
    return Number.isInteger(index)
      ? { index, setSize: Number.isInteger(setSize) ? setSize : undefined }
      : null;
  }

  const tableRow = node.closest<HTMLElement>(
    '[data-slot="virtual-table-row"][data-row-index]'
  );
  if (!tableRow) return null;
  if (tableRow.dataset.askrVirtualComposite !== 'true') return null;
  const index = Number(tableRow.dataset.rowIndex);
  const rowCount = Number(
    tableRow
      .closest('[data-slot="virtual-table"]')
      ?.querySelector('[role="grid"]')
      ?.getAttribute('aria-rowcount')
  );
  return Number.isInteger(index)
    ? {
        index,
        setSize: Number.isInteger(rowCount)
          ? Math.max(0, rowCount - 1)
          : undefined,
      }
    : null;
}

export function compositeItemCount(
  items: readonly CompositePlacement[]
): number {
  return items.reduce(
    (count, item) => Math.max(count, item.setSize ?? item.index + 1),
    0
  );
}

export function firstEnabledCompositeItemIndex(
  items: readonly (CompositePlacement & { disabled: boolean })[]
): number {
  return items.find((item) => !item.disabled)?.index ?? 0;
}

export function disabledCompositeItemIndexes(
  items: readonly (CompositePlacement & { disabled: boolean })[]
): number[] {
  return items.filter((item) => item.disabled).map((item) => item.index);
}

// A list knows where rows of differing heights start; the DOM does not.
const virtualScrollers = new WeakMap<Element, (index: number) => void>();

export function registerVirtualScroller(
  viewport: Element,
  scrollToIndex: (index: number) => void
) {
  virtualScrollers.set(viewport, scrollToIndex);
}

export function scrollVirtualCompositeToIndex(index: number) {
  const active =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const row = active?.closest<HTMLElement>(
    '[data-slot="virtual-list-row"], [data-slot="virtual-table-row"]'
  );
  const viewport = row?.closest<HTMLElement>(
    '[data-slot="virtual-list"], [data-slot="virtual-table"]'
  );
  const rowHeight = Number(
    row?.getAttribute('data-askr-virtual-list-row-height') ??
      row?.getAttribute('data-askr-virtual-table-row-height')
  );

  const scrollToIndex = viewport && virtualScrollers.get(viewport);
  if (scrollToIndex) {
    scrollToIndex(index);
  } else if (viewport && Number.isFinite(rowHeight) && rowHeight > 0) {
    viewport.scrollTop = index * rowHeight;
    viewport.dispatchEvent(new Event('scroll'));
  }
}
