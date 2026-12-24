import type { Collection } from '@askrjs/askr/foundations/structures';
import { isDisabledByFieldset } from '../composite-order';
import { findEnabledIndex } from '../roving-focus';
import { resolveVirtualCompositePlacement } from '../virtual-composite';
import { getCompositeItemFocusTracker } from './composite';

export function repairFocusForDisabledItem<
  TMetadata extends { disabled: boolean; index: number },
>(options: {
  collection: Collection<HTMLElement, TMetadata>;
  current?: boolean;
  disabled: boolean;
  index: number;
  loop: boolean;
  node: HTMLElement | null;
  setCurrentIndex: (index: number) => void;
}) {
  const { collection, current, disabled, index, loop, node, setCurrentIndex } =
    options;

  if (!node) {
    return;
  }

  const tracker = getCompositeItemFocusTracker(node);
  const becameDisabled = disabled && !tracker.disabled;
  const moved = tracker.index !== undefined && tracker.index !== index;
  tracker.index = index;
  tracker.disabled = disabled;

  // A retained focused node does not fire focus again when its index changes.
  if (moved && !disabled && node.ownerDocument.activeElement === node) {
    queueMicrotask(() => {
      if (
        tracker.index === index &&
        !tracker.disabled &&
        node.ownerDocument.activeElement === node
      )
        setCurrentIndex(index);
    });
  }

  if (
    !becameDisabled ||
    (!tracker.focused && !current) ||
    tracker.repairQueued
  ) {
    return;
  }

  tracker.repairQueued = true;
  queueMicrotask(() => {
    tracker.repairQueued = false;

    if (!tracker.disabled) {
      return;
    }

    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement &&
      activeElement !== node &&
      activeElement !== document.body &&
      activeElement.isConnected
    ) {
      tracker.focused = false;
      return;
    }

    const items = collection
      .items()
      .filter((item) => !isDisabledByFieldset(item.node) || item.node === node)
      .sort((left, right) => left.metadata.index - right.metadata.index);
    const currentPosition = items.findIndex(
      (item) => item.metadata.index === index
    );
    const following = items
      .slice(currentPosition + 1)
      .find((item) => !item.metadata.disabled);
    const wrapped = loop
      ? items
          .slice(0, Math.max(currentPosition, 0))
          .find((item) => !item.metadata.disabled)
      : undefined;
    const preceding = !loop
      ? items
          .slice(0, Math.max(currentPosition, 0))
          .reverse()
          .find((item) => !item.metadata.disabled)
      : undefined;
    const target = following ?? wrapped ?? preceding;

    tracker.focused = false;

    if (!target?.node.isConnected) {
      if (
        activeElement instanceof HTMLElement &&
        activeElement.hasAttribute('disabled')
      ) {
        activeElement.blur();
      }
      return;
    }

    setCurrentIndex(target.metadata.index);
    target.node.focus();
  });
}

/**
 * Removing the focused menu item drops focus to the body, where arrows and
 * typeahead no longer reach the menu. Call when an item's node detaches.
 */
export function repairFocusForRemovedItem<
  TMetadata extends { disabled: boolean; index: number },
>(options: {
  collection: Collection<HTMLElement, TMetadata>;
  index: number;
  node: HTMLElement;
  setCurrentIndex: (index: number) => void;
  /** Items in the whole list, for a virtualized one. */
  setSize?: number;
  loop: boolean;
}) {
  const { collection, index, node, setCurrentIndex } = options;
  const tracker = getCompositeItemFocusTracker(node);
  const menu = tracker.menu;
  if (
    !menu ||
    (!tracker.focused && node.ownerDocument.activeElement !== node)
  ) {
    return;
  }

  queueMicrotask(() => {
    if (
      node.isConnected ||
      !menu.isConnected ||
      menu.dataset.state === 'closed'
    ) {
      return;
    }
    const active = menu.ownerDocument.activeElement;
    if (active !== menu.ownerDocument.body && active !== node) return;

    tracker.focused = false;
    if (isScrolledOut(collection, index, options.setSize)) {
      holdFocusOnMenu(menu, options);
      return;
    }
    const items = collection
      .items()
      .filter(
        (item) =>
          !item.metadata.disabled &&
          !isDisabledByFieldset(item.node) &&
          item.node.isConnected
      )
      .sort((left, right) => left.metadata.index - right.metadata.index);
    const target =
      items.find((item) => item.metadata.index >= index) ??
      items[items.length - 1];
    if (!target) return;
    setCurrentIndex(target.metadata.index);
    target.node.focus({ preventScroll: true });
  });
}

/**
 * Whether a virtualized row left the mounted window, rather than its item
 * leaving the list: the list is as long as before and the window is elsewhere.
 */
function isScrolledOut(
  collection: Collection<HTMLElement, { index: number }>,
  index: number,
  setSize: number | undefined
): boolean {
  const mounted = collection.items().filter((item) => item.node.isConnected);
  if (setSize === undefined || mounted.length === 0) return false;
  const indexes = mounted.map((item) => item.metadata.index);
  return (
    resolveVirtualCompositePlacement(mounted[0]!.node)?.setSize === setSize &&
    (index < Math.min(...indexes) || index > Math.max(...indexes))
  );
}

/**
 * The focused row was scrolled out of a virtualized menu. Picking another row
 * would let Enter act on one nobody chose, so the menu takes focus, and the next
 * arrow key goes on from the row that had it.
 */
function holdFocusOnMenu<
  TMetadata extends { disabled: boolean; index: number },
>(
  menu: HTMLElement,
  options: {
    collection: Collection<HTMLElement, TMetadata>;
    index: number;
    setSize?: number;
    loop: boolean;
    setCurrentIndex: (index: number) => void;
  }
) {
  const { collection, index, loop, setCurrentIndex } = options;
  let setSize = options.setSize!;
  const ownerDocument = menu.ownerDocument;
  const ownerWindow = ownerDocument.defaultView!;
  const activeElement = () =>
    (menu.getRootNode() as Document | ShadowRoot).activeElement;
  const mounted = (at: number) =>
    collection
      .items()
      .find((item) => item.metadata.index === at && item.node.isConnected);
  let seeking = false;

  const seek = (at: number, step: 1 | -1, frames: number) => {
    const item = mounted(at);
    if (item && !item.metadata.disabled) {
      seeking = false;
      setCurrentIndex(at);
      item.node.focus({ preventScroll: true });
      item.node.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (item) {
      const next = findEnabledIndex(at, step, setSize, loop);
      if (next === undefined) seeking = false;
      else seek(next, step, 10);
      return;
    }
    const row = menu.querySelector(
      '[data-askr-virtual-list-row-height], [data-askr-virtual-table-row-height]'
    );
    const viewport = row?.closest<HTMLElement>(
      '[data-slot="virtual-list"], [data-slot="virtual-table"]'
    );
    const height = Number(
      row?.getAttribute('data-askr-virtual-list-row-height') ??
        row?.getAttribute('data-askr-virtual-table-row-height')
    );
    if (!viewport || !(height > 0) || frames === 0) {
      seeking = false;
      return;
    }
    viewport.scrollTo({ top: at * height, behavior: 'instant' });
    viewport.dispatchEvent(new Event('scroll'));
    ownerWindow.requestAnimationFrame(() => {
      if (activeElement() === menu) seek(at, step, frames - 1);
      else seeking = false;
    });
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.target !== menu) return;
    const orientation = menu.getAttribute('aria-orientation') ?? 'vertical';
    const forward =
      ownerWindow.getComputedStyle(menu).direction === 'rtl'
        ? 'ArrowLeft'
        : 'ArrowRight';
    const vertical = orientation === 'vertical';
    let step: 1 | -1 | undefined;
    if (vertical && event.key === 'ArrowDown') step = 1;
    if (vertical && event.key === 'ArrowUp') step = -1;
    if (!vertical && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
      step = event.key === forward ? 1 : -1;
    if (step === undefined) return;
    event.preventDefault();
    if (seeking) return;
    // The list may have been filtered since the row left.
    const row = collection.items().find((item) => item.node.isConnected);
    setSize =
      (row && resolveVirtualCompositePlacement(row.node)?.setSize) ?? setSize;
    // Past the end, the nearest row is the last one.
    const from = index < setSize ? index : step === 1 ? setSize - 2 : setSize;
    const next = findEnabledIndex(from, step, setSize, loop);
    if (next === undefined) return;
    seeking = true;
    seek(next, step, 10);
  };

  // A few frames first: keyboard navigation that scrolled the row away focuses
  // its target meanwhile.
  const take = (frames: number) => {
    ownerWindow.requestAnimationFrame(() => {
      if (
        !menu.isConnected ||
        ownerDocument.activeElement !== ownerDocument.body
      )
        return;
      if (frames > 0) {
        take(frames - 1);
        return;
      }
      const temporary = !menu.hasAttribute('tabindex');
      if (temporary) menu.tabIndex = -1;
      const release = () => {
        if (activeElement() === menu) return;
        menu.removeEventListener('keydown', handleKeyDown, true);
        menu.removeEventListener('blur', release);
        if (temporary) menu.removeAttribute('tabindex');
      };
      menu.addEventListener('keydown', handleKeyDown, true);
      menu.addEventListener('blur', release);
      menu.focus({ preventScroll: true });
    });
  };
  take(4);
}
