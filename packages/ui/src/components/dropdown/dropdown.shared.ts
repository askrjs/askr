import { defineScope, readScope } from '@askrjs/askr';
import type { Ref } from '@askrjs/askr/foundations/utilities';
import type { SsrIdRegistration } from '../_internal/ssr-id-association';
import {
  getMenuCollection,
  getMenuCollectionItems,
  type MenuItemMetadata,
} from '../_internal/menu';
import type { OverlayPortal } from '../_internal/overlay';
import {
  compositeItemCount,
  disabledCompositeItemIndexes,
  firstEnabledCompositeItemIndex,
  readVirtualCompositeIdentity,
} from '../_internal/virtual-composite';

/** Dropdown State Input. */
export type DropdownStateInput = {
  dropdownId: string;
  currentIndexCandidate: number;
};

/** Shape of the Dropdown Root Context Value. */
export type DropdownRootContextValue = {
  dropdownId: string;
  overlayIdentity: object;
  idAssociation: {
    automatic: { controls: boolean };
    sync: (detached?: boolean) => void;
    ssrContentId: SsrIdRegistration;
  };
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Whether it is open now, not at the render that made this value. */
  isOpen: () => boolean;
  contentId: string;
  controlledContentId: () => string | undefined;
  portal: OverlayPortal;
  currentIndexCandidate: number;
  setCurrentIndex: (index: number) => void;
  focusItem: (index: number) => void;
  restoreItemFocus: (index: number, node: HTMLElement | null) => void;
  resolvedState: DropdownResolvedState;
  handleTypeaheadKeyDown: (event: KeyboardEvent) => boolean;
  handleTypeaheadKeyUp: (event: KeyboardEvent) => boolean;
};

/** Shape of the Dropdown Render Context Value. */
export type DropdownRenderContextValue = {
  claimItemIndex: () => number;
  virtualIdentity: string | null;
};

/** Dropdown Resolved State. */
export type DropdownResolvedState = {
  items: MenuItemMetadata[];
  currentIndex: number;
  disabledIndexes: number[];
  itemCount: number;
};

export const DropdownRootContext = defineScope<DropdownRootContextValue | null>(
  null
);
export const DropdownRenderContext =
  defineScope<DropdownRenderContextValue | null>(null);

/** Reads the ref attached to an asChild host element. */
export function readDropdownChildRef(
  children: unknown
): Ref<Element> | undefined {
  if (typeof children !== 'object' || children === null) return undefined;
  return (children as { props?: { ref?: Ref<Element> } }).props?.ref;
}

/** Removes caller values for ARIA attributes owned by Dropdown state. */
export function omitDropdownStateAriaProps<T extends object>(
  props: T,
  attributes: readonly string[]
): T {
  let result: T | undefined;
  for (const attribute of attributes) {
    if (!Object.prototype.hasOwnProperty.call(props, attribute)) continue;
    result ??= { ...props };
    delete (result as Record<string, unknown>)[attribute];
  }
  return result ?? props;
}

/**
 * Reads the Dropdown Root Context; throws if called outside its provider.
 */
export function readDropdownRootContext(): DropdownRootContextValue {
  const context = readScope(DropdownRootContext);

  if (!context) {
    throw new Error('Dropdown components must be used within <Dropdown>');
  }

  return context;
}

/**
 * Reads the Dropdown Render Context; throws if called outside its provider.
 */
export function readDropdownRenderContext(): DropdownRenderContextValue {
  const context = readScope(DropdownRenderContext);

  if (!context) {
    throw new Error('DropdownItem must be used within <Dropdown>');
  }

  return context;
}

/**
 * Creates a fresh Dropdown Render Context instance.
 */
export function createDropdownRenderContext(): DropdownRenderContextValue {
  let nextItemIndex = 0;

  return {
    virtualIdentity: readVirtualCompositeIdentity(),
    claimItemIndex: () => {
      const index = nextItemIndex;
      nextItemIndex += 1;
      return index;
    },
  };
}

/**
 * Computes the resolved Dropdown State (collection items, current index,
 * and disabled indexes) from root context input.
 */
export function resolveDropdownState(
  root: DropdownStateInput
): DropdownResolvedState {
  const items = getMenuCollectionItems(getMenuCollection(root.dropdownId));
  const fallbackIndex = firstEnabledCompositeItemIndex(items);
  const itemCount = compositeItemCount(items);
  const allItemsDisabled =
    items.length > 0 &&
    itemCount <= items.length &&
    items.every((item) => item.disabled);
  const candidateIndex = root.currentIndexCandidate;
  const candidate = items.find((item) => item.index === candidateIndex);
  const candidateInRange =
    candidateIndex >= 0 && candidateIndex < Math.max(itemCount, 1);
  const currentIndex =
    (candidate && !candidate.disabled) || (!candidate && candidateInRange)
      ? candidateIndex
      : allItemsDisabled
        ? -1
        : fallbackIndex;

  return {
    items,
    currentIndex,
    disabledIndexes: disabledCompositeItemIndexes(items),
    itemCount,
  };
}
