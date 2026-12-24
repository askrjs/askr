import type { JSX } from '@askrjs/askr/jsx-runtime';
import { cspNonce, derive, getSignal, state } from '@askrjs/askr';
import type { JSXElement } from '@askrjs/askr/foundations/structures';
import type { Ref } from '@askrjs/askr/foundations/utilities';
import { composeRefs, mergeProps } from '@askrjs/askr/foundations/utilities';
import {
  assertPositiveVirtualHeight,
  buildVariableVirtualOffsets,
  buildVirtualKeyIndexMap,
  createVirtualAnchor,
  createVariableVirtualAnchor,
  resolveVirtualAppendedCount,
  resolveVirtualRange,
  resolveVariableVirtualRange,
  resolveVariableVirtualScrollTopForIndex,
  resolveVariableVirtualScrollTopFromAnchor,
  resolveVirtualRetainedAnchorKey,
  resolveVirtualScrollTopForBottom,
  resolveVirtualScrollTopForIndex,
  resolveVirtualScrollTopFromAnchor,
  resolveVirtualTotalHeight,
  resolveVirtualIsAtBottom,
  resolveVirtualStyleHeight,
  setRefValue,
  type VirtualOverscan,
  type VirtualRange,
} from '../_internal/virtualization';
import { isJsxElement } from '../_internal/jsx';
import {
  dynamicAttributeSelector,
  removeDynamicStyleRuleWhenUnused,
  setDynamicStyleRule,
  prepareDynamicStyleRule,
} from '../_internal/dynamic-style';
import { setInlineRuleStyles } from '../_internal/inline-style';
import {
  extendVirtualCompositeIdentity,
  readVirtualCompositeIdentity,
  readVirtualCompositeOwner,
  registerVirtualScroller,
  type VirtualCompositeScopeValue,
  VirtualCompositeIdentityContext,
} from '../_internal/virtual-composite';
import type {
  VirtualListApi,
  VirtualListAsChildProps,
  VirtualListProps,
  VirtualListRowComponent,
  VirtualListState,
} from './virtual-list.types';

type StateCell<T> = (() => T) & {
  set: (next: T | ((prev: T) => T)) => void;
};

type ListMeasurement = {
  keys: string[];
  rowHeights: number[] | null;
  rowHeightOffsets: number[] | null;
};

type ListCalculation<Item> = {
  items: readonly Item[];
  getKey: (item: Item, index: number) => string | number;
  getRowHeight: ((item: Item, index: number) => number) | undefined;
  compute: () => ListMeasurement;
};

function virtualListLayoutProps<Item>(
  entry: VirtualListEntry<Item>,
  kind: 'row' | 'spacer',
  height: number
): Record<string, string> {
  const value = String(height);
  const attribute = `data-askr-virtual-list-${kind}-height`;
  const key = `virtual-list:${kind}:${value}`;
  const selector = dynamicAttributeSelector(attribute, value);
  (entry.setLayoutStyleRule ?? setDynamicStyleRule)(
    key,
    selector,
    {
      height: `${height}px`,
      'list-style': 'none',
      flex: '0 0 auto',
      overflow: 'hidden',
      ...(kind === 'spacer' ? { 'pointer-events': 'none' } : {}),
    },
    entry.layoutNonce
  );
  entry.nextLayoutRules.set(key, selector);
  return { [attribute]: value };
}

function commitVirtualListLayoutRules<Item>(entry: VirtualListEntry<Item>) {
  for (const [key, selector] of entry.layoutRules) {
    if (!entry.nextLayoutRules.has(key)) {
      removeDynamicStyleRuleWhenUnused(key, selector);
    }
  }
  entry.layoutRules = entry.nextLayoutRules;
  entry.nextLayoutRules = new Map();
}

type VirtualListEntry<Item> = {
  node: HTMLElement | null;
  userRef: Ref<HTMLElement> | undefined;
  apiRef: Ref<VirtualListApi<Item> | null> | undefined;
  commitRef: ((node: HTMLElement | null) => void) | undefined;
  scrollTopState: StateCell<number>;
  viewportHeightState: StateCell<number>;
  renderVersionState: StateCell<number> | undefined;
  viewportHeightHint: number;
  rowHeight: number;
  rowHeights: number[] | null;
  rowHeightOffsets: number[] | null;
  listCalculation: ListCalculation<Item> | null;
  overscan: VirtualOverscan;
  rowComponent: VirtualListRowComponent<Item>;
  keys: string[];
  keyIndexMap: Map<string, number>;
  placements: Map<string, VirtualCompositeScopeValue>;
  followBottomEnabled: boolean;
  followBottomActive: boolean;
  /** `setFollowBottom`, until the `followBottom` prop next changes. */
  followBottomOverride: boolean | null;
  followBottomProp: boolean;
  followBottomThreshold: number;
  pendingUnseenCount: number;
  pendingScrollTop: number | null;
  /** Frames spent waiting for the list to grow to the pending position. */
  pendingScrollWaits: number;
  interactionVersion: number;
  pendingCommitFrame: number | null;
  resizeCommitFrame: number | null;
  resizeObserver: ResizeObserver | null;
  windowResizeHandler: (() => void) | null;
  rootRef: (node: HTMLElement | null) => void;
  handleScroll: ((event?: Event, programmatic?: boolean) => void) | undefined;
  /** With `asChild`, the component's listener calls `onScroll` itself. */
  asChild: boolean;
  onScroll: ((event: Event) => void) | undefined;
  handleResize: (() => void) | undefined;
  schedulePendingScrollTop: () => void;
  api: VirtualListApi<Item>;
  visibleRange: VirtualRange;
  layoutRules: Map<string, string>;
  nextLayoutRules: Map<string, string>;
  layoutNonce: string | undefined;
  setLayoutStyleRule?: typeof setDynamicStyleRule;
};

function writeVirtualListScrollTop<Item>(
  entry: VirtualListEntry<Item>,
  node: HTMLElement,
  nextScrollTop: number
) {
  if (node.scrollTop === nextScrollTop) return;
  node.scrollTop = nextScrollTop;
  // A queued native scroll event is programmatic only if it still matches the
  // live position adopted by this write. Clamped/no-op writes leave no targets.
  entry.scrollTopState?.set(node.scrollTop);
}

function resolveEntryTotalHeight<Item>(entry: VirtualListEntry<Item>): number {
  if (entry.rowHeights) {
    return (
      entry.rowHeightOffsets?.[entry.rowHeights.length] ??
      entry.rowHeights.reduce((total, height) => total + height, 0)
    );
  }
  return resolveVirtualTotalHeight(entry.keys.length, entry.rowHeight);
}

function resolveEntryRange<Item>(
  entry: VirtualListEntry<Item>,
  scrollTop: number,
  viewportHeight: number
): VirtualRange {
  if (entry.rowHeights) {
    return resolveVariableVirtualRange({
      rowHeights: entry.rowHeights,
      rowOffsets: entry.rowHeightOffsets ?? undefined,
      scrollTop,
      viewportHeight,
      overscan: entry.overscan,
    });
  }
  return resolveVirtualRange({
    totalCount: entry.keys.length,
    rowHeight: entry.rowHeight,
    scrollTop,
    viewportHeight,
    overscan: entry.overscan,
  });
}

function resolveVirtualListScope<Item>(
  entry: VirtualListEntry<Item>,
  parentIdentity: string | null,
  rowKey: string,
  index: number,
  placementEnabled: boolean
): VirtualCompositeScopeValue {
  const identity = extendVirtualCompositeIdentity(
    parentIdentity,
    'list-row',
    rowKey
  );
  const existing = entry.placements.get(rowKey);
  if (
    existing?.identity === identity &&
    existing.index === index &&
    existing.setSize === entry.keys.length &&
    existing.placementEnabled === placementEnabled
  ) {
    return existing;
  }
  const scope = {
    identity,
    index,
    setSize: entry.keys.length,
    placementEnabled,
  };
  entry.placements.set(rowKey, scope);
  return scope;
}

function cloneJsxElement(
  element: JSXElement,
  props: Record<string, unknown>,
  children: unknown
) {
  const childRef = element.props?.ref as Ref<Element> | undefined;
  const injectedRef = props.ref as Ref<Element> | undefined;
  const nextProps = mergeProps(element.props ?? {}, {
    ...props,
    children,
  });
  if (injectedRef) {
    nextProps.ref = composeRefs(childRef, injectedRef);
  }

  return {
    ...element,
    props: nextProps,
  } as JSXElement;
}

const virtualListEntries = new WeakMap<object, VirtualListEntry<unknown>>();

function getVirtualListEntry<Item>(key: object): VirtualListEntry<Item> {
  const existing = virtualListEntries.get(key);
  if (existing) {
    return existing as VirtualListEntry<Item>;
  }

  const entry = {} as VirtualListEntry<Item>;
  entry.layoutRules = new Map();
  entry.nextLayoutRules = new Map();
  const readScrollTop = () => entry.scrollTopState!();
  const setScrollTop = (nextScrollTop: number) => {
    entry.scrollTopState!.set(nextScrollTop);
  };
  const writeScrollTop = (node: HTMLElement, nextScrollTop: number) => {
    writeVirtualListScrollTop(entry, node, nextScrollTop);
  };
  const readViewportHeight = () => entry.viewportHeightState!();
  const setViewportHeight = (nextViewportHeight: number) => {
    entry.viewportHeightState!.set(nextViewportHeight);
  };
  const getCurrentVisibleRange = () => {
    const currentScrollTop = readScrollTop();
    const currentViewportHeight =
      readViewportHeight() || entry.viewportHeightHint;
    const effectiveScrollTop =
      entry.pendingScrollTop !== null &&
      entry.pendingScrollTop !== currentScrollTop
        ? entry.pendingScrollTop
        : currentScrollTop;

    return resolveEntryRange(entry, effectiveScrollTop, currentViewportHeight);
  };

  const bumpRenderVersion = () => {
    entry.renderVersionState?.set((currentVersion) => currentVersion + 1);
  };

  const applyPendingScrollTop = () => {
    const pendingScrollTop = entry.pendingScrollTop;
    const node = entry.node;

    if (pendingScrollTop === null || !node) {
      return;
    }

    // A hidden or unsized list cannot scroll. Keep the request for the resize
    // observer instead of asking again every frame.
    if (pendingScrollTop > 0 && node.clientHeight === 0) return;

    // Give the new rows a moment to lay out, then take what can be reached:
    // browsers round sizes, so the computed position may never exist.
    const reachable = node.scrollHeight - node.clientHeight;
    if (pendingScrollTop > reachable + 1 && entry.pendingScrollWaits < 2) {
      entry.pendingScrollWaits += 1;
      schedulePendingScrollTop();
      return;
    }
    entry.pendingScrollWaits = 0;

    const viewportHeight = readViewportHeight() || entry.viewportHeightHint;
    const maxScrollTop = resolveVirtualScrollTopForBottom(
      resolveEntryTotalHeight(entry),
      viewportHeight
    );
    const nextScrollTop = Math.min(Math.max(0, pendingScrollTop), maxScrollTop);
    entry.pendingScrollTop = null;

    if (node.scrollTop !== nextScrollTop) {
      writeScrollTop(node, nextScrollTop);
    }

    if (readScrollTop() !== node.scrollTop) {
      setScrollTop(node.scrollTop);
    }

    entry.handleScroll?.(undefined, true);
  };

  const updateVisibleRange = (scrollTop: number, viewportHeight: number) => {
    entry.visibleRange = resolveEntryRange(entry, scrollTop, viewportHeight);
  };

  const schedulePendingScrollTop = () => {
    if (entry.pendingScrollTop === null || entry.pendingCommitFrame !== null) {
      return;
    }

    if (typeof requestAnimationFrame !== 'function') {
      applyPendingScrollTop();
      return;
    }

    // Defer the DOM write until after the render commit so anchor correction
    // happens against the updated item window, not the stale tree.
    entry.pendingCommitFrame = requestAnimationFrame(() => {
      entry.pendingCommitFrame = null;
      applyPendingScrollTop();
    });
  };

  const handleScroll = (event?: Event, programmatic = false) => {
    const node = entry.node;

    // A capturing listener also sees nested elements scroll.
    if (!node || (!entry.asChild && event && event.target !== node)) {
      return;
    }

    // Read the live scroll position from the viewport so visible range math
    // stays aligned with the browser's actual scroll state.
    const nextScrollTop = node.scrollTop;

    if (event) {
      entry.interactionVersion += 1;
      programmatic = nextScrollTop === readScrollTop();
      if (!programmatic && entry.pendingScrollTop !== null) {
        entry.pendingScrollTop = null;
        if (entry.pendingCommitFrame !== null) {
          cancelAnimationFrame(entry.pendingCommitFrame);
          entry.pendingCommitFrame = null;
        }
      }
    }

    if (readScrollTop() !== nextScrollTop) {
      setScrollTop(nextScrollTop);
    }

    const totalHeight = resolveEntryTotalHeight(entry);
    const viewportHeight = readViewportHeight();
    const isAtBottom = resolveVirtualIsAtBottom(
      nextScrollTop,
      viewportHeight,
      totalHeight,
      entry.followBottomThreshold
    );

    if (entry.followBottomEnabled && !programmatic) {
      entry.followBottomActive = isAtBottom;

      if (isAtBottom) {
        entry.pendingUnseenCount = 0;
      }
    }

    updateVisibleRange(nextScrollTop, viewportHeight);
    bumpRenderVersion();

    if (event && entry.asChild) {
      entry.onScroll?.(event);
    }
  };

  const handleResize = () => {
    const node = entry.node;

    if (!node) {
      return;
    }

    // The viewport height is a layout read, but virtualization needs the live
    // container size to keep the window math and scroll clamping correct.
    const nextViewportHeight =
      node.clientHeight || Number.parseFloat(node.style.height || '') || 0;

    if (readViewportHeight() !== nextViewportHeight) {
      setViewportHeight(nextViewportHeight);
    }

    if (node.clientHeight > 0) schedulePendingScrollTop();

    const totalHeight = resolveEntryTotalHeight(entry);
    const maxScrollTop = resolveVirtualScrollTopForBottom(
      totalHeight,
      nextViewportHeight
    );

    if (entry.followBottomEnabled && entry.followBottomActive) {
      if (node.scrollTop !== maxScrollTop) {
        writeScrollTop(node, maxScrollTop);
        if (readScrollTop() !== maxScrollTop) {
          setScrollTop(maxScrollTop);
        }
      }
      return;
    }

    if (node.scrollTop > maxScrollTop) {
      writeScrollTop(node, maxScrollTop);
      if (readScrollTop() !== maxScrollTop) {
        setScrollTop(maxScrollTop);
      }
    }

    updateVisibleRange(
      readScrollTop(),
      readViewportHeight() || entry.viewportHeightHint
    );
    bumpRenderVersion();
  };

  const scheduleResize = () => {
    if (entry.resizeCommitFrame !== null) {
      return;
    }

    if (typeof requestAnimationFrame !== 'function') {
      entry.resizeCommitFrame = -1;
      queueMicrotask(() => {
        entry.resizeCommitFrame = null;
        handleResize();
      });
      return;
    }

    // ResizeObserver callbacks are measurement-only. Defer every state/DOM
    // write until the next frame so the observer delivery cannot feed back
    // into the same browser resize cycle.
    entry.resizeCommitFrame = requestAnimationFrame(() => {
      entry.resizeCommitFrame = null;
      handleResize();
    });
  };

  let attachmentGeneration = 0;
  let capture = true;
  const rootRef = (node: HTMLElement | null) => {
    if (entry.node === node) {
      return;
    }
    const generation = ++attachmentGeneration;

    if (node === null) {
      for (const [key, selector] of entry.layoutRules) {
        removeDynamicStyleRuleWhenUnused(key, selector);
      }
      entry.layoutRules.clear();
    }

    if (entry.pendingCommitFrame !== null) {
      cancelAnimationFrame(entry.pendingCommitFrame);
      entry.pendingCommitFrame = null;
    }

    if (entry.resizeCommitFrame !== null) {
      if (entry.resizeCommitFrame >= 0) {
        cancelAnimationFrame(entry.resizeCommitFrame);
      }
      entry.resizeCommitFrame = null;
    }

    entry.resizeObserver?.disconnect();
    entry.resizeObserver = null;

    if (entry.windowResizeHandler) {
      window.removeEventListener('resize', entry.windowResizeHandler);
      entry.windowResizeHandler = null;
    }

    if (entry.node) {
      entry.node.removeEventListener('scroll', handleScroll, capture);
    }

    entry.node = node;

    if (!node) {
      return;
    }

    registerVirtualScroller(node, (index) => entry.api.scrollToIndex(index));
    queueMicrotask(() => {
      if (entry.node !== node || attachmentGeneration !== generation) {
        return;
      }

      // Read the live container height once on mount so the initial render can
      // clamp the window before the first scroll interaction.
      const nextViewportHeight =
        node.clientHeight || Number.parseFloat(node.style.height || '') || 0;
      setViewportHeight(nextViewportHeight);
      setScrollTop(node.scrollTop);
      bumpRenderVersion();

      // Capture runs this before the application's `onScroll` on the viewport.
      // With `asChild`, the child's own `onScroll` runs first instead.
      capture = !entry.asChild;
      node.addEventListener('scroll', handleScroll, { capture, passive: true });

      if (typeof ResizeObserver !== 'undefined') {
        entry.resizeObserver = new ResizeObserver(() => {
          scheduleResize();
        });
        entry.resizeObserver.observe(node);
      } else {
        entry.windowResizeHandler = handleResize;
        window.addEventListener('resize', handleResize);
      }

      handleScroll();
      handleResize();
      schedulePendingScrollTop();
    });
  };

  const api: VirtualListApi<Item> = {
    scrollToIndex(index, alignment = 'start') {
      entry.interactionVersion += 1;
      const node = entry.node;
      const viewportHeight = readViewportHeight() || entry.viewportHeightHint;
      const nextScrollTop = entry.rowHeights
        ? resolveVariableVirtualScrollTopForIndex(
            index,
            entry.rowHeights,
            viewportHeight,
            alignment,
            entry.rowHeightOffsets ?? undefined
          )
        : resolveVirtualScrollTopForIndex(
            index,
            entry.rowHeight,
            viewportHeight,
            entry.keys.length,
            alignment
          );

      entry.followBottomActive = alignment === 'end';
      entry.pendingUnseenCount = 0;
      entry.pendingScrollTop = nextScrollTop;
      entry.schedulePendingScrollTop();

      if (node && node.scrollTop !== nextScrollTop) {
        writeScrollTop(node, nextScrollTop);
      }

      updateVisibleRange(nextScrollTop, viewportHeight);
      bumpRenderVersion();
    },
    scrollToTop() {
      this.scrollToIndex(0, 'start');
    },
    scrollToBottom() {
      entry.interactionVersion += 1;
      const node = entry.node;
      const viewportHeight = readViewportHeight() || entry.viewportHeightHint;
      const totalHeight = resolveEntryTotalHeight(entry);
      const nextScrollTop = resolveVirtualScrollTopForBottom(
        totalHeight,
        viewportHeight
      );

      entry.pendingScrollTop = nextScrollTop;
      entry.schedulePendingScrollTop();

      if (node && node.scrollTop !== nextScrollTop) {
        writeScrollTop(node, nextScrollTop);
      }

      entry.followBottomActive = true;
      entry.pendingUnseenCount = 0;

      updateVisibleRange(nextScrollTop, viewportHeight);
      bumpRenderVersion();
    },
    getState() {
      const visibleRange = getCurrentVisibleRange();
      const scrollTop =
        entry.pendingScrollTop !== null
          ? entry.pendingScrollTop
          : readScrollTop();
      const viewportHeight = readViewportHeight() || entry.viewportHeightHint;

      return buildVirtualListState(
        entry,
        visibleRange,
        scrollTop,
        viewportHeight
      );
    },
    getVisibleRange() {
      return getCurrentVisibleRange();
    },
    getItemCount() {
      return entry.keys.length;
    },
    getScrollTop() {
      return entry.pendingScrollTop !== null
        ? entry.pendingScrollTop
        : readScrollTop();
    },
    isAtTop() {
      return getCurrentVisibleRange().isAtTop;
    },
    isAtBottom() {
      return getCurrentVisibleRange().isAtBottom;
    },
    isFollowingBottom() {
      return entry.followBottomEnabled && entry.followBottomActive;
    },
    getPendingUnseenCount() {
      return entry.pendingUnseenCount;
    },
    setFollowBottom(nextFollowBottom: boolean) {
      entry.interactionVersion += 1;
      entry.followBottomOverride = nextFollowBottom;
      entry.followBottomEnabled = nextFollowBottom;
      entry.followBottomActive =
        nextFollowBottom && entry.visibleRange.isAtBottom;

      if (!nextFollowBottom) {
        entry.pendingUnseenCount = 0;
      } else if (entry.visibleRange.isAtBottom) {
        entry.pendingUnseenCount = 0;
      }
    },
  };

  entry.api = api;
  entry.rootRef = rootRef;
  entry.handleScroll = handleScroll;
  entry.handleResize = handleResize;
  entry.schedulePendingScrollTop = schedulePendingScrollTop;
  entry.resizeObserver = null;
  entry.windowResizeHandler = null;
  entry.node = entry.node ?? null;
  entry.userRef = entry.userRef ?? undefined;
  entry.apiRef = entry.apiRef ?? undefined;
  entry.rowHeight = entry.rowHeight ?? 0;
  entry.rowHeights = entry.rowHeights ?? null;
  entry.rowHeightOffsets = entry.rowHeightOffsets ?? null;
  entry.listCalculation = entry.listCalculation ?? null;
  entry.overscan = entry.overscan ?? 0;
  entry.rowComponent = entry.rowComponent ?? (() => null as never);
  entry.keys = entry.keys ?? [];
  entry.keyIndexMap = entry.keyIndexMap ?? new Map<string, number>();
  entry.placements =
    entry.placements ?? new Map<string, VirtualCompositeScopeValue>();
  entry.followBottomEnabled = entry.followBottomEnabled ?? false;
  entry.followBottomActive = entry.followBottomActive ?? false;
  entry.followBottomOverride = null;
  entry.followBottomProp = false;
  entry.followBottomThreshold = entry.followBottomThreshold ?? 0;
  entry.pendingUnseenCount = entry.pendingUnseenCount ?? 0;
  entry.pendingScrollTop = entry.pendingScrollTop ?? null;
  entry.pendingScrollWaits = 0;
  entry.interactionVersion = 0;
  entry.pendingCommitFrame = entry.pendingCommitFrame ?? null;
  entry.resizeCommitFrame = entry.resizeCommitFrame ?? null;
  entry.visibleRange =
    entry.visibleRange ??
    resolveVirtualRange({
      totalCount: 0,
      rowHeight: 1,
      scrollTop: 0,
      viewportHeight: 0,
      overscan: 0,
    });

  virtualListEntries.set(key, entry as VirtualListEntry<unknown>);
  return entry as VirtualListEntry<Item>;
}

function getListHostElementName(element: JSXElement | null): string {
  if (!element || typeof element.type !== 'string') {
    return 'div';
  }

  return element.type.toLowerCase();
}

function buildVirtualListState<Item>(
  entry: VirtualListEntry<Item>,
  visibleRange: VirtualRange,
  scrollTop: number,
  viewportHeight: number
): VirtualListState {
  const totalHeight = resolveEntryTotalHeight(entry);

  return {
    count: entry.keys.length,
    scrollTop,
    viewportHeight,
    totalHeight,
    visibleRange,
    isAtTop: visibleRange.isAtTop,
    isAtBottom: visibleRange.isAtBottom,
    followBottom: entry.followBottomEnabled && entry.followBottomActive,
    pendingUnseenCount: entry.pendingUnseenCount,
  };
}

function renderVirtualListRows<Item>(
  entry: VirtualListEntry<Item>,
  items: readonly Item[],
  visibleRange: VirtualRange,
  rendersSemanticListItems: boolean,
  parentVirtualIdentity: string | null,
  placementEnabled: boolean
) {
  const rows: JSXElement[] = [];

  if (visibleRange.renderStartIndex === -1) {
    return rows;
  }

  const RowHost = rendersSemanticListItems ? 'li' : 'div';

  const pushSpacer = (position: 'before' | 'after', height: number) => {
    if (height <= 0) {
      return;
    }

    rows.push(
      <RowHost
        key={`virtual-list-spacer-${position}`}
        aria-hidden="true"
        data-slot="virtual-list-spacer"
        data-position={position}
        {...virtualListLayoutProps(entry, 'spacer', height)}
      />
    );
  };

  pushSpacer('before', visibleRange.beforeSpacerHeight);

  for (
    let index = visibleRange.renderStartIndex;
    index <= visibleRange.renderEndIndex;
    index += 1
  ) {
    const item = items[index];
    const rowKey = entry.keys[index];
    const isVisible =
      index >= visibleRange.visibleStartIndex &&
      index <= visibleRange.visibleEndIndex;
    const RowComponent = entry.rowComponent;

    rows.push(
      <RowHost
        key={rowKey}
        role={rendersSemanticListItems ? undefined : 'listitem'}
        aria-posinset={index + 1}
        aria-setsize={entry.keys.length}
        data-slot="virtual-list-row"
        data-index={String(index)}
        data-key={rowKey}
        data-visible={isVisible ? 'true' : 'false'}
        data-askr-virtual-composite={placementEnabled ? 'true' : 'false'}
        {...virtualListLayoutProps(
          entry,
          'row',
          entry.rowHeights?.[index] ?? entry.rowHeight
        )}
      >
        <VirtualCompositeIdentityContext
          value={resolveVirtualListScope(
            entry,
            parentVirtualIdentity,
            rowKey,
            index,
            placementEnabled
          )}
        >
          <RowComponent
            item={item}
            index={index}
            rowKey={rowKey}
            isVisible={isVisible}
          />
        </VirtualCompositeIdentityContext>
      </RowHost>
    );
  }

  pushSpacer('after', visibleRange.afterSpacerHeight);

  return rows;
}

function syncVirtualListItems<Item>(
  entry: VirtualListEntry<Item>,
  {
    keys: nextKeys,
    rowHeights: nextRowHeights,
    rowHeightOffsets: nextRowHeightOffsets,
  }: ListMeasurement
) {
  const previousKeys = entry.keys;
  const nextKeySet = new Set(nextKeys);
  for (const key of entry.placements.keys()) {
    if (!nextKeySet.has(key)) entry.placements.delete(key);
  }
  const nextKeyIndexMap = buildVirtualKeyIndexMap(nextKeys);
  const previousVisibleKeys =
    entry.visibleRange.visibleStartIndex < 0
      ? []
      : previousKeys.slice(
          entry.visibleRange.visibleStartIndex,
          entry.visibleRange.visibleEndIndex + 1
        );
  const currentScrollTop =
    entry.pendingScrollTop !== null
      ? entry.pendingScrollTop
      : entry.scrollTopState();
  const currentViewportHeight =
    entry.viewportHeightState() || entry.viewportHeightHint;
  const currentTotalHeight = resolveEntryTotalHeight(entry);
  const nextTotalHeight = nextRowHeights
    ? (nextRowHeightOffsets?.[nextRowHeights.length] ?? 0)
    : resolveVirtualTotalHeight(nextKeys.length, entry.rowHeight);
  const bottomPinned =
    entry.followBottomEnabled &&
    entry.followBottomActive &&
    resolveVirtualIsAtBottom(
      currentScrollTop,
      currentViewportHeight,
      currentTotalHeight,
      entry.followBottomThreshold
    );

  if (bottomPinned) {
    entry.followBottomActive = true;
    entry.pendingUnseenCount = 0;
    entry.pendingScrollTop = resolveVirtualScrollTopForBottom(
      nextTotalHeight,
      currentViewportHeight
    );
  } else {
    const anchorKey = resolveVirtualRetainedAnchorKey(
      previousVisibleKeys,
      nextKeyIndexMap
    );

    if (anchorKey !== null) {
      const anchor = entry.rowHeights
        ? createVariableVirtualAnchor(
            anchorKey,
            previousVisibleKeys,
            entry.visibleRange.visibleStartIndex,
            currentScrollTop,
            entry.rowHeights,
            entry.rowHeightOffsets ?? undefined
          )
        : createVirtualAnchor(
            anchorKey,
            previousVisibleKeys,
            entry.visibleRange.visibleStartIndex,
            currentScrollTop,
            entry.rowHeight
          );

      if (anchor) {
        const nextScrollTop = nextRowHeights
          ? resolveVariableVirtualScrollTopFromAnchor(
              anchor,
              nextKeyIndexMap,
              nextRowHeights,
              nextRowHeightOffsets ?? undefined
            )
          : resolveVirtualScrollTopFromAnchor(
              anchor,
              nextKeyIndexMap,
              entry.rowHeight
            );

        if (nextScrollTop !== null) {
          entry.pendingScrollTop = nextScrollTop;
        }
      }
    }

    const appendedCount = resolveVirtualAppendedCount(previousKeys, nextKeys);

    if (entry.followBottomEnabled && appendedCount > 0) {
      entry.pendingUnseenCount += appendedCount;
    }
  }

  entry.keys = nextKeys;
  entry.keyIndexMap = nextKeyIndexMap;
  entry.rowHeights = nextRowHeights;
  entry.rowHeightOffsets = nextRowHeightOffsets;

  const maxScrollTop = resolveVirtualScrollTopForBottom(
    nextTotalHeight,
    currentViewportHeight
  );
  entry.pendingScrollTop = Math.min(
    Math.max(0, entry.pendingScrollTop ?? currentScrollTop),
    maxScrollTop
  );

  if (entry.pendingScrollTop !== null) {
    entry.schedulePendingScrollTop();
  }
}

/**
 * Renders a part of `virtual-list`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function VirtualList<Item>(props: VirtualListProps<Item>): JSX.Element;
export function VirtualList<Item>(
  props: VirtualListAsChildProps<Item>
): JSX.Element;
export function VirtualList<Item>(
  props: VirtualListProps<Item> | VirtualListAsChildProps<Item>
): JSX.Element {
  const {
    asChild = false,
    apiRef,
    children,
    followBottom = false,
    getKey,
    items,
    overscan = 0,
    ref,
    rowComponent: RowComponent,
    rowHeight: rowHeightProp,
    getRowHeight,
    onScroll,
    viewport,
    ...rest
  } = props as (VirtualListProps<Item> | VirtualListAsChildProps<Item>) & {
    onScroll?: (event: Event) => void;
  };

  const rowHeight = assertPositiveVirtualHeight(rowHeightProp, 'rowHeight');
  const parentVirtualIdentity = readVirtualCompositeIdentity();
  const virtualCompositeOwner = readVirtualCompositeOwner();
  const layoutNonce = cspNonce();
  const instanceState = state({}) as StateCell<object>;
  const committedEntry = getVirtualListEntry<Item>(instanceState());
  const pendingScrollTopAtRender = committedEntry.pendingScrollTop;
  const interactionVersionAtRender = committedEntry.interactionVersion;
  const unseenCountAtRender = committedEntry.pendingUnseenCount;
  const layoutStyleRules = new Map<
    string,
    {
      publish: () => void;
      selector: string;
      declarations: Parameters<typeof prepareDynamicStyleRule>[2];
    }
  >();
  const setLayoutStyleRule: typeof prepareDynamicStyleRule = (
    key,
    selector,
    declarations,
    nonce
  ) => {
    const publish = prepareDynamicStyleRule(key, selector, declarations, nonce);
    layoutStyleRules.set(key, { publish, selector, declarations });
    return publish;
  };
  let entry = {
    ...committedEntry,
    setLayoutStyleRule,
    nextLayoutRules: new Map(committedEntry.nextLayoutRules),
  };
  const scrollTopState = state(0) as StateCell<number>;
  const viewportHeightState = state(0) as StateCell<number>;
  const renderVersionState = state(0) as StateCell<number>;
  entry.renderVersionState = renderVersionState;
  const renderVersion = renderVersionState();
  const viewportHeightHint = resolveVirtualStyleHeight(rest.style);

  const attachment = state({
    node: null as HTMLElement | null,
    root: null as Node | null,
    binding: null as ((node: HTMLElement | null) => void) | null,
    pendingDetach: 0,
    cleanupRegistered: false,
  })();
  const cleanupSignal = getSignal();
  const releaseAttachment = () => {
    const binding = attachment.binding;
    attachment.node = null;
    attachment.root = null;
    attachment.binding = null;
    attachment.pendingDetach += 1;
    binding?.(null);
  };
  if (!attachment.cleanupRegistered) {
    attachment.cleanupRegistered = true;
    cleanupSignal.addEventListener('abort', releaseAttachment, { once: true });
  }

  const bindingRef: (node: HTMLElement | null) => void =
    entry.userRef === ref && entry.apiRef === apiRef && entry.commitRef
      ? entry.commitRef
      : composeRefs(entry.rootRef, ref, (node: HTMLElement | null) => {
          if (node) {
            // Cache only bindings adopted by a committed DOM attachment.
            committedEntry.userRef = ref;
            committedEntry.apiRef = apiRef;
            committedEntry.commitRef = bindingRef;
          }
          setRefValue(apiRef, node ? committedEntry.api : null);
        });
  entry.scrollTopState = scrollTopState;
  entry.viewportHeightState = viewportHeightState;
  entry.rowHeight = rowHeight;
  const previousListCalculation = committedEntry.listCalculation;
  const listCalculation =
    previousListCalculation?.items === items &&
    previousListCalculation.getKey === getKey &&
    previousListCalculation.getRowHeight === getRowHeight
      ? previousListCalculation
      : {
          items,
          getKey,
          getRowHeight,
          compute: (): ListMeasurement => {
            const rowHeights = getRowHeight
              ? items.map((item, index) =>
                  assertPositiveVirtualHeight(
                    getRowHeight(item, index),
                    'getRowHeight result'
                  )
                )
              : null;
            return {
              keys: items.map((item, index) => String(getKey(item, index))),
              rowHeights,
              rowHeightOffsets: rowHeights
                ? buildVariableVirtualOffsets(rowHeights)
                : null,
            };
          },
        };
  // Track in-place store edits as well as new arrays and callbacks.
  // Scroll-only renders reuse the committed keys and height measurements.
  const measurement = derive(listCalculation.compute)();
  entry.layoutNonce = layoutNonce;
  entry.viewportHeightHint = viewportHeightHint;
  entry.overscan = overscan;
  entry.asChild = asChild;
  entry.onScroll = onScroll;
  entry.rowComponent = RowComponent;
  const followBottomProp = Boolean(followBottom);
  if (entry.followBottomProp !== followBottomProp) {
    entry.followBottomProp = followBottomProp;
    entry.followBottomOverride = null;
  }
  entry.followBottomEnabled = entry.followBottomOverride ?? followBottomProp;
  entry.followBottomThreshold =
    typeof followBottom === 'boolean'
      ? rowHeight
      : Math.max(0, followBottom.threshold ?? rowHeight);

  let scheduleScroll = false;
  if (entry.keys !== measurement.keys) {
    // Reconcile proposed identities without exposing them to the live API or
    // scheduling scroll writes before this render attaches to the DOM.
    entry = {
      ...entry,
      placements: new Map(entry.placements),
      nextLayoutRules: new Map(entry.nextLayoutRules),
      schedulePendingScrollTop: () => {
        scheduleScroll = true;
      },
    };
    syncVirtualListItems(entry, measurement);
  }

  const currentScrollTop = entry.scrollTopState();
  const effectiveScrollTop =
    entry.pendingScrollTop !== null &&
    entry.pendingScrollTop !== currentScrollTop
      ? entry.pendingScrollTop
      : currentScrollTop;
  const viewportHeight = viewportHeightState() || viewportHeightHint;
  const visibleRange = resolveEntryRange(
    entry,
    effectiveScrollTop,
    viewportHeight
  );

  entry.visibleRange = visibleRange;

  const semanticHost = asChild && isJsxElement(children) ? children : null;
  const rendersSemanticListItems =
    getListHostElementName(semanticHost) === 'ul' ||
    getListHostElementName(semanticHost) === 'ol';

  const content = (
    <>
      {renderVirtualListRows(
        entry,
        items,
        visibleRange,
        rendersSemanticListItems,
        parentVirtualIdentity,
        virtualCompositeOwner
      )}
    </>
  );
  commitVirtualListLayoutRules(entry);

  const committedIdentity = {
    renderVersionState: entry.renderVersionState,
    scrollTopState: entry.scrollTopState,
    viewportHeightState: entry.viewportHeightState,
    rowHeight: entry.rowHeight,
    layoutNonce: entry.layoutNonce,
    viewportHeightHint: entry.viewportHeightHint,
    overscan: entry.overscan,
    asChild: entry.asChild,
    onScroll: entry.onScroll,
    rowComponent: entry.rowComponent,
    followBottomEnabled: entry.followBottomEnabled,
    followBottomOverride: entry.followBottomOverride,
    followBottomProp: entry.followBottomProp,
    followBottomThreshold: entry.followBottomThreshold,
    keys: entry.keys,
    keyIndexMap: entry.keyIndexMap,
    listCalculation,
    placements: entry.placements,
    rowHeights: entry.rowHeights,
    rowHeightOffsets: entry.rowHeightOffsets,
    followBottomActive: entry.followBottomActive,
    pendingUnseenCount: entry.pendingUnseenCount,
    pendingScrollTop: entry.pendingScrollTop,
    visibleRange: entry.visibleRange,
    layoutRules: entry.layoutRules,
    nextLayoutRules: entry.nextLayoutRules,
  };
  const commitRef = (node: HTMLElement | null) => {
    if (!node) {
      if (!attachment.node) return;
      if (
        cleanupSignal.aborted ||
        attachment.node.getRootNode() !== attachment.root
      ) {
        releaseAttachment();
      } else {
        // Ref replacement detaches the previous callback before attaching this
        // render's callback. Retain unchanged caller bindings across that pair.
        const pendingDetach = ++attachment.pendingDetach;
        queueMicrotask(() => {
          if (attachment.pendingDetach === pendingDetach) releaseAttachment();
        });
      }
      return;
    }
    attachment.pendingDetach += 1;
    const bindingChanged =
      attachment.node !== node || attachment.binding !== bindingRef;
    if (bindingChanged) releaseAttachment();
    for (const { publish } of layoutStyleRules.values()) publish();
    setInlineRuleStyles(
      node,
      '[data-slot="virtual-list"]',
      layoutStyleRules.values()
    );
    const interactionChanged =
      committedEntry.interactionVersion !== interactionVersionAtRender;
    const pendingScrollTop = committedEntry.pendingScrollTop;
    const pendingScrollChanged =
      interactionChanged || pendingScrollTop !== pendingScrollTopAtRender;
    const followBottomActive = committedEntry.followBottomActive;
    const {
      followBottomEnabled,
      followBottomOverride,
      followBottomProp: previousFollowBottomProp,
    } = committedEntry;
    const pendingUnseenCount = committedEntry.pendingUnseenCount;
    const restoreScrollTop =
      scrollTopState() === currentScrollTop && !pendingScrollChanged;
    Object.assign(committedEntry, committedIdentity);
    if (pendingScrollChanged)
      committedEntry.pendingScrollTop = pendingScrollTop;
    if (interactionChanged) {
      if (previousFollowBottomProp === followBottomProp) {
        committedEntry.followBottomEnabled = followBottomEnabled;
        committedEntry.followBottomOverride = followBottomOverride;
      }
      committedEntry.followBottomActive = followBottomActive;
      committedEntry.pendingUnseenCount = followBottomActive
        ? 0
        : pendingUnseenCount +
          Math.max(
            0,
            committedIdentity.pendingUnseenCount - unseenCountAtRender
          );
      committedEntry.visibleRange = resolveEntryRange(
        committedEntry,
        pendingScrollTop ?? scrollTopState(),
        viewportHeightState() || viewportHeightHint
      );
    }
    // Child focus can clamp the viewport before new row and spacer CSS commits.
    // Keep a later row-ref reveal and track restoration like other API writes.
    if (restoreScrollTop) {
      writeVirtualListScrollTop(committedEntry, node, effectiveScrollTop);
    }
    if (scheduleScroll) committedEntry.schedulePendingScrollTop();
    if (bindingChanged) {
      attachment.node = node;
      attachment.root = node.getRootNode();
      attachment.binding = bindingRef;
      bindingRef(node);
    }
  };
  const finalProps = mergeProps(rest, {
    ref: commitRef,
    role: rendersSemanticListItems ? undefined : 'list',
    'data-slot': 'virtual-list',
    'data-virtual-list': 'true',
    'data-viewport': viewport,
  });

  if (asChild) {
    if (!isJsxElement(children)) {
      throw new Error(
        'VirtualList asChild mode requires a single JSX element host'
      );
    }

    return cloneJsxElement(
      children,
      {
        ...(finalProps as Record<string, unknown>),
        'data-virtual-scroll-top': String(currentScrollTop),
        'data-virtual-viewport-height': String(viewportHeight),
        'data-virtual-render-version': String(renderVersion),
        'data-virtual-visible-start-index': String(
          visibleRange.visibleStartIndex
        ),
        'data-virtual-visible-end-index': String(visibleRange.visibleEndIndex),
      },
      content
    );
  }

  return (
    <div
      {...finalProps}
      onScroll={onScroll}
      data-virtual-scroll-top={String(currentScrollTop)}
      data-virtual-viewport-height={String(viewportHeight)}
      data-virtual-render-version={String(renderVersion)}
      data-virtual-visible-start-index={String(visibleRange.visibleStartIndex)}
      data-virtual-visible-end-index={String(visibleRange.visibleEndIndex)}
    >
      {content}
    </div>
  );
}
