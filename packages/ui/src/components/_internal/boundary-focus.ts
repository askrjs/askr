import { isDisabledByFieldset } from './composite-order';
import { findEnabledIndex } from './roving-focus';

type BoundaryItem = {
  node: HTMLElement;
  metadata: { index: number; disabled: boolean };
};

type BoundaryOptions = {
  itemCount: number;
  /** The mounted items, read again after every scroll of a virtualized list. */
  collection: { items: () => readonly BoundaryItem[] };
  onNavigate: (index: number) => void;
};

/** Where a search through unmounted rows started. */
type Search = { node: Element; index: number | undefined; scrollTop: number };

const searches = new WeakMap<HTMLElement, Search>();

const VIEWPORT = '[data-slot="virtual-list"], [data-slot="virtual-table"]';
const LIST_ROW_HEIGHT = 'data-askr-virtual-list-row-height';
const TABLE_ROW_HEIGHT = 'data-askr-virtual-table-row-height';
const ROWS =
  '[data-slot="virtual-list-row"][data-index], [data-slot="virtual-table-row"][data-row-index]';

/** Inputs that have no use of their own for Home and End. */
const BUTTON_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'reset',
  'submit',
]);

function keepsBoundaryKeys(target: EventTarget | undefined): boolean {
  if (target instanceof HTMLInputElement) {
    return !BUTTON_INPUTS.has(target.type);
  }

  return (
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function mountedItems(collection: BoundaryOptions['collection']) {
  return new Map(
    collection.items().map((item) => [item.metadata.index, item] as const)
  );
}

/** Rows of the list that are mounted without an item, such as headers. */
function emptyRows(viewport: HTMLElement) {
  const empty = new Set<number>();
  for (const row of viewport.querySelectorAll<HTMLElement>(ROWS)) {
    if (
      row.closest(VIEWPORT) === viewport &&
      !row.querySelector('[data-roving-index]')
    ) {
      empty.add(Number(row.dataset.index ?? row.dataset.rowIndex));
    }
  }
  return empty;
}

/**
 * The first enabled index at or beyond `from`. Rows that are not mounted have
 * not said whether they are disabled, so they count as enabled.
 */
function pickIndex(
  options: BoundaryOptions,
  from: number,
  step: 1 | -1,
  viewport?: HTMLElement
) {
  const mounted = mountedItems(options.collection);
  const empty = viewport && emptyRows(viewport);
  const index = findEnabledIndex(
    from - step,
    step,
    options.itemCount,
    false,
    (candidate) => {
      const item = mounted.get(candidate);
      return item === undefined
        ? empty?.has(candidate) === true
        : item.metadata.disabled || isDisabledByFieldset(item.node);
    }
  );
  return { index, mounted: index !== undefined && mounted.has(index) };
}

/** The current height of a row, which can change while a search runs. */
function rowHeightOf(viewport: Element): number {
  const row = viewport.querySelector(
    `[${LIST_ROW_HEIGHT}], [${TABLE_ROW_HEIGHT}]`
  );
  return Number(
    row?.getAttribute(LIST_ROW_HEIGHT) ?? row?.getAttribute(TABLE_ROW_HEIGHT)
  );
}

/**
 * Scrolls a virtualized list until an enabled item is mounted, starting at
 * `first`. Focus waits on the viewport meanwhile, because the row holding it
 * is unmounted by the scroll.
 */
function searchRows(
  options: BoundaryOptions,
  viewport: HTMLElement,
  target: Element,
  first: number,
  step: 1 | -1
) {
  const ownerWindow = viewport.ownerDocument.defaultView!;
  const previous = searches.get(viewport);
  // A repeated key while searching still returns to the first item.
  const origin: Search =
    previous && target === viewport
      ? { ...previous }
      : {
          node: target,
          index: Array.from(mountedItems(options.collection).values()).find(
            (item) => item.node.contains(target)
          )?.metadata.index,
          scrollTop: viewport.scrollTop,
        };
  searches.set(viewport, origin);

  if (!viewport.hasAttribute('tabindex')) {
    viewport.tabIndex = -1;
    viewport.addEventListener(
      'blur',
      () => viewport.removeAttribute('tabindex'),
      { once: true }
    );
  }
  viewport.focus({ preventScroll: true });

  const scroll = (top: number) => {
    // A list that scrolls smoothly would still be at the old position.
    viewport.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    viewport.dispatchEvent(new Event('scroll'));
  };
  // Bring the row in at the far edge, so the window covers the rows inward.
  const reveal = (index: number) => {
    const rowHeight = rowHeightOf(viewport);
    scroll(
      step === 1
        ? index * rowHeight
        : (index + 1) * rowHeight - viewport.clientHeight
    );
  };

  let index = first;
  let returning = false;
  let waited = 0;
  let held = 0;
  let sliceStart = ownerWindow.performance.now();

  // Rows mount within microtasks. A long disabled run yields a frame between
  // slices, so the page stays responsive.
  const later = (frame: boolean) => {
    if (!frame && ownerWindow.performance.now() - sliceStart < 50) {
      queueMicrotask(tick);
      return;
    }
    ownerWindow.requestAnimationFrame(() => {
      sliceStart = ownerWindow.performance.now();
      tick();
    });
  };

  const tick = () => {
    const root = viewport.getRootNode() as Document | ShadowRoot;
    // Home or End again, a pointer or a closing popup took over. Other keys do
    // not: without the search, focus would stay on the list with no item.
    if (searches.get(viewport) !== origin || root.activeElement !== viewport) {
      return;
    }

    const next = returning
      ? { index, mounted: mountedItems(options.collection).has(index) }
      : pickIndex(options, index, step, viewport);
    if (next.index !== undefined && next.mounted) {
      // WebKit can still apply an earlier scroll position a frame later, which
      // would unmount the row. Take focus there once the list has kept it.
      index = next.index;
      if (++held < 3) {
        later(true);
        return;
      }
      searches.delete(viewport);
      options.onNavigate(index);
      return;
    }
    held = 0;

    if (next.index !== undefined && next.index !== index) {
      index = next.index;
      waited = 0;
      reveal(index);
      later(false);
      return;
    }

    if (next.index !== undefined && ++waited < 10) {
      // The list can write an earlier position back after a late render.
      reveal(index);
      later(true);
      return;
    }

    // The row focus came from did not mount again.
    if (returning) return;

    // Nothing enabled that way: put focus back where it was.
    scroll(origin.scrollTop);
    if (origin.index === undefined) {
      searches.delete(viewport);
      (origin.node as HTMLElement).focus({ preventScroll: true });
      return;
    }
    index = origin.index;
    returning = true;
    waited = 0;
    later(false);
  };

  reveal(index);
  later(false);
}

/**
 * Moves to the first enabled item on Home and the last on End. Modified keys
 * stay with the browser, and a field that edits with these keys keeps them.
 */
export function handleBoundaryKeyDown(
  event: KeyboardEvent,
  options: BoundaryOptions
): void {
  // Inside a shadow root `event.target` is only the host.
  const target = event.composedPath()[0];
  if (
    (event.key !== 'Home' && event.key !== 'End') ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    keepsBoundaryKeys(target)
  ) {
    return;
  }

  const moved = focusBoundaryItem(
    event.key === 'Home' ? 1 : -1,
    target as Element,
    event.currentTarget as Element,
    options
  );
  if (moved) event.preventDefault();
}

/**
 * Focuses the first (`step` 1) or last (-1) enabled item, scrolling a
 * virtualized list to it. `from` holds focus and `container` holds the list.
 */
export function focusBoundaryItem(
  step: 1 | -1,
  from: Element,
  container: Element,
  options: BoundaryOptions
): boolean {
  const first = pickIndex(
    options,
    step === 1 ? 0 : options.itemCount - 1,
    step
  );
  if (first.index === undefined) return false;

  const viewport = first.mounted
    ? null
    : (from.closest<HTMLElement>(VIEWPORT) ??
      container.querySelector<HTMLElement>(VIEWPORT));
  if (viewport && rowHeightOf(viewport) > 0) {
    searchRows(options, viewport, from, first.index, step);
  } else {
    options.onNavigate(first.index);
  }
  return true;
}
