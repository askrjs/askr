import type { JSX } from '@askrjs/askr/jsx-runtime';
import { cspNonce, derive, getSignal, state } from '@askrjs/askr';
import type { JSXElement } from '@askrjs/askr/foundations/structures';
import type { Ref } from '@askrjs/askr/foundations/utilities';
import { composeRefs, mergeProps } from '@askrjs/askr/foundations/utilities';
import {
  assertPositiveVirtualHeight,
  resolveVirtualRange,
  resolveVirtualScrollTopForBottom,
  resolveVirtualScrollTopForIndex,
  resolveVirtualTotalHeight,
  resolveVirtualStyleHeight,
  setRefValue,
  type VirtualOverscan,
  type VirtualRange,
  type VirtualScrollAlignment,
} from '../_internal/virtualization';
import { isJsxElement } from '../_internal/jsx';
import { resolveCompoundId } from '../_internal/id';
import {
  readVirtualCompositeIdentity,
  readVirtualCompositeOwner,
  type VirtualCompositeScopeValue,
  VirtualCompositeIdentityContext,
} from '../_internal/virtual-composite';
import type {
  VirtualTableApi,
  VirtualTableAsChildProps,
  VirtualTableColumn,
  VirtualTableProps,
} from './virtual-table.types';
import {
  clearVirtualTableLayoutRules,
  commitVirtualTableLayoutRules,
  virtualTableLayoutProps,
} from './style-injection';
import { resolveVirtualTableScope } from './identity-wiring';
import { prepareDynamicStyleRule } from '../_internal/dynamic-style';
import { setInlineRuleStyles } from '../_internal/inline-style';
import {
  buildVirtualTableState,
  syncVirtualTableRows,
} from './virtualization-orchestration';

type StateCell<T> = (() => T) & {
  set: (next: T | ((prev: T) => T)) => void;
};

const VIRTUAL_TABLE_INTERACTIVE_TARGET_SELECTOR = [
  'a[href]',
  'area[href]',
  'audio[controls]',
  'button',
  'embed',
  'iframe',
  'input',
  'label',
  'object',
  'select',
  'summary',
  'textarea',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="grid"]',
  '[role="gridcell"]',
  '[role="link"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="scrollbar"]',
  '[role="searchbox"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="textbox"]',
  '[role="tree"]',
  '[role="treegrid"]',
  '[role="treeitem"]',
].join(',');

function isVirtualTableInteractiveEventTarget(
  event: Event,
  boundary: Element | null
): boolean {
  if (!boundary) {
    return false;
  }

  const eventPath = event.composedPath();
  const boundaryIndex = eventPath.indexOf(boundary);

  if (boundaryIndex >= 0) {
    return eventPath
      .slice(0, boundaryIndex)
      .some(
        (target) =>
          target instanceof Element &&
          target.matches(VIRTUAL_TABLE_INTERACTIVE_TARGET_SELECTOR)
      );
  }

  const target = event.target;
  const interactiveTarget =
    target instanceof Element
      ? target.closest(VIRTUAL_TABLE_INTERACTIVE_TARGET_SELECTOR)
      : null;

  return Boolean(
    interactiveTarget &&
    interactiveTarget !== boundary &&
    boundary.contains(interactiveTarget)
  );
}

type VirtualTableEntry<Row> = {
  wrapperNode: HTMLElement | null;
  tableNode: HTMLTableElement | null;
  userRef: Ref<HTMLElement> | undefined;
  apiRef: Ref<VirtualTableApi<Row> | null> | undefined;
  commitRef: ((node: HTMLElement | null) => void) | undefined;
  scrollTopState: StateCell<number>;
  viewportHeightState: StateCell<number>;
  viewportHeightHint: number;
  selectedKeyState: StateCell<string | null>;
  rowHeight: number;
  headerHeight: number;
  overscan: VirtualOverscan;
  columns: readonly VirtualTableColumn<Row>[];
  rowsRef: readonly Row[] | null;
  readKeys?: () => string[];
  keys: string[];
  keyIndexMap: Map<string, number>;
  placements: Map<string, VirtualCompositeScopeValue>;
  pendingScrollTop: number | null;
  pendingCommitFrame: number | null;
  resizeCommitFrame: number | null;
  resizeObserver: ResizeObserver | null;
  windowResizeHandler: (() => void) | null;
  rootRef: (node: HTMLElement | null) => void;
  tableRef: (node: HTMLTableElement | null) => void;
  handleScroll: () => void;
  /** With `asChild`, the component's listener calls `onScroll` itself. */
  asChild: boolean;
  onScroll: ((event: Event) => void) | undefined;
  handleResize: () => void;
  handleKeyDown: (event: KeyboardEvent) => void;
  schedulePendingScrollTop: () => void;
  api: VirtualTableApi<Row>;
  visibleRange: VirtualRange;
  onRowClick:
    | ((
        row: Row,
        rowIndex: number,
        rowKey: string,
        event: MouseEvent | KeyboardEvent
      ) => void)
    | undefined;
  getKey: ((row: Row, index: number) => string | number) | null;
  layoutRules: Map<string, string>;
  nextLayoutRules: Map<string, string>;
  layoutNonce: string | undefined;
};

const virtualTableEntries = new WeakMap<object, VirtualTableEntry<unknown>>();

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

function getVirtualTableEntry<Row>(
  key: object,
  scrollTopState: StateCell<number>,
  viewportHeightState: StateCell<number>
): VirtualTableEntry<Row> {
  const existing = virtualTableEntries.get(key);

  if (existing) {
    return existing as VirtualTableEntry<Row>;
  }

  const entry = {} as VirtualTableEntry<Row>;
  entry.layoutRules = new Map();
  entry.nextLayoutRules = new Map();

  const applyPendingScrollTop = () => {
    const pendingScrollTop = entry.pendingScrollTop;
    const node = entry.wrapperNode;

    if (pendingScrollTop === null || !node) {
      return;
    }

    const viewportHeight =
      entry.viewportHeightState() || entry.viewportHeightHint;
    const bodyViewportHeight = Math.max(0, viewportHeight - entry.headerHeight);
    const maxScrollTop = resolveVirtualScrollTopForBottom(
      resolveVirtualTotalHeight(entry.keys.length, entry.rowHeight),
      bodyViewportHeight
    );
    const nextScrollTop = Math.min(Math.max(0, pendingScrollTop), maxScrollTop);
    entry.pendingScrollTop = null;

    if (node.scrollTop !== nextScrollTop) {
      node.scrollTop = nextScrollTop;
    }

    if (scrollTopState() !== nextScrollTop) {
      scrollTopState.set(nextScrollTop);
    }

    entry.handleScroll?.();
  };

  const schedulePendingScrollTop = () => {
    if (entry.pendingScrollTop === null || entry.pendingCommitFrame !== null) {
      return;
    }

    if (typeof requestAnimationFrame !== 'function') {
      applyPendingScrollTop();
      return;
    }

    // Defer the DOM write until after the render commit so the table keeps the
    // previously visible row anchored when rows are inserted or removed.
    entry.pendingCommitFrame = requestAnimationFrame(() => {
      entry.pendingCommitFrame = null;
      applyPendingScrollTop();
    });
  };

  const handleScroll = (event?: Event) => {
    const node = entry.wrapperNode;

    // A capturing listener also sees nested elements scroll.
    if (!node || (!entry.asChild && event && event.target !== node)) {
      return;
    }

    // Read the live scroll position from the wrapper so the table window math
    // stays aligned with the browser's actual scroll state.
    const nextScrollTop = node.scrollTop;

    // A delayed event for an already tracked programmatic write does not
    // represent a new user position and must not cancel a newer anchor.
    if (
      event &&
      entry.pendingScrollTop !== null &&
      nextScrollTop !== scrollTopState()
    ) {
      entry.pendingScrollTop = null;
      if (entry.pendingCommitFrame !== null) {
        cancelAnimationFrame(entry.pendingCommitFrame);
        entry.pendingCommitFrame = null;
      }
    }

    if (scrollTopState() !== nextScrollTop) {
      scrollTopState.set(nextScrollTop);
    }

    if (event && entry.asChild) {
      entry.onScroll?.(event);
    }
  };

  const handleResize = () => {
    const node = entry.wrapperNode;

    if (!node) {
      return;
    }

    // The viewport height is a layout read, but virtualization needs the live
    // container size to keep the body window and scroll clamping correct.
    const nextViewportHeight =
      node.clientHeight || Number.parseFloat(node.style.height || '') || 0;

    if (viewportHeightState() !== nextViewportHeight) {
      viewportHeightState.set(nextViewportHeight);
    }

    const bodyViewportHeight = Math.max(
      0,
      nextViewportHeight - entry.headerHeight
    );
    const bodyTotalHeight = resolveVirtualTotalHeight(
      entry.keys.length,
      entry.rowHeight
    );
    const maxScrollTop = resolveVirtualScrollTopForBottom(
      bodyTotalHeight,
      bodyViewportHeight
    );

    if (node.scrollTop > maxScrollTop) {
      node.scrollTop = maxScrollTop;

      if (scrollTopState() !== maxScrollTop) {
        scrollTopState.set(maxScrollTop);
      }
    }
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

  const handleKeyDown = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      isVirtualTableInteractiveEventTarget(event, entry.tableNode)
    ) {
      return;
    }

    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    const currentKey = entry.selectedKeyState();
    const currentIndex =
      currentKey === null ? -1 : (entry.keyIndexMap.get(currentKey) ?? -1);
    const visibleRange = entry.visibleRange;
    const fallbackIndex =
      visibleRange.visibleStartIndex >= 0 ? visibleRange.visibleStartIndex : 0;
    const lastVisibleIndex =
      visibleRange.visibleEndIndex >= 0
        ? visibleRange.visibleEndIndex
        : Math.max(0, entry.keys.length - 1);
    const pageStep = Math.max(1, visibleRange.visibleCount || 1);
    let nextIndex = -1;

    switch (event.key) {
      case 'ArrowDown':
        nextIndex = currentIndex >= 0 ? currentIndex + 1 : fallbackIndex;
        break;
      case 'ArrowUp':
        nextIndex = currentIndex >= 0 ? currentIndex - 1 : lastVisibleIndex;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = entry.keys.length - 1;
        break;
      case 'PageDown':
        nextIndex =
          currentIndex >= 0
            ? currentIndex + pageStep
            : Math.min(entry.keys.length - 1, fallbackIndex + pageStep);
        break;
      case 'PageUp':
        nextIndex =
          currentIndex >= 0
            ? currentIndex - pageStep
            : Math.max(0, lastVisibleIndex - pageStep);
        break;
      case 'Enter': {
        const row = entry.rowsRef?.[currentIndex];
        if (currentIndex >= 0 && row !== undefined && entry.onRowClick) {
          event.preventDefault();
          entry.onRowClick(row, currentIndex, currentKey!, event);
        }
        return;
      }
      default:
        return;
    }

    if (entry.keys.length === 0) {
      return;
    }

    event.preventDefault();
    selectRowByIndex(nextIndex);
  };

  let attachmentGeneration = 0;
  let capture = true;
  const rootRef = (node: HTMLElement | null) => {
    if (entry.wrapperNode === node) {
      return;
    }
    const generation = ++attachmentGeneration;

    if (node === null) {
      clearVirtualTableLayoutRules(entry);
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

    if (entry.wrapperNode) {
      entry.wrapperNode.removeEventListener('scroll', handleScroll, capture);
    }

    entry.wrapperNode = node;

    if (!node) {
      return;
    }

    queueMicrotask(() => {
      if (entry.wrapperNode !== node || attachmentGeneration !== generation) {
        return;
      }

      // Read the live container height once on mount so the initial render can
      // clamp the body window before the first scroll interaction.
      const nextViewportHeight =
        node.clientHeight || Number.parseFloat(node.style.height || '') || 0;
      viewportHeightState.set(nextViewportHeight);
      scrollTopState.set(node.scrollTop);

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

  const tableRef = (node: HTMLTableElement | null) => {
    entry.tableNode = node;
  };

  const scrollToIndex = (
    index: number,
    alignment: VirtualScrollAlignment = 'start'
  ) => {
    const node = entry.wrapperNode;
    const bodyViewportHeight = Math.max(
      0,
      (viewportHeightState() || entry.viewportHeightHint) - entry.headerHeight
    );
    const nextScrollTop = resolveVirtualScrollTopForIndex(
      index,
      entry.rowHeight,
      bodyViewportHeight,
      entry.keys.length,
      alignment
    );

    entry.pendingScrollTop = nextScrollTop;
    entry.schedulePendingScrollTop();

    if (node && node.scrollTop !== nextScrollTop) {
      node.scrollTop = nextScrollTop;
    }

    if (scrollTopState() !== nextScrollTop) {
      scrollTopState.set(nextScrollTop);
    }
  };

  const selectRowByIndex = (index: number, reveal = true) => {
    if (!Number.isInteger(index) || index < 0 || index >= entry.keys.length) {
      return;
    }
    entry.selectedKeyState.set(entry.keys[index]);

    // The visible range counts a row that shows only a pixel, so compare the
    // row's edges with the body viewport under the sticky header.
    const body =
      (viewportHeightState() || entry.viewportHeightHint) - entry.headerHeight;
    if (reveal && body > 0) {
      const scrollTop =
        entry.pendingScrollTop ??
        entry.wrapperNode?.scrollTop ??
        scrollTopState();
      const top = index * entry.rowHeight;

      if (top < scrollTop) {
        scrollToIndex(index, 'start');
      } else if (top + entry.rowHeight > scrollTop + body) {
        scrollToIndex(index, entry.rowHeight > body ? 'start' : 'end');
      }
    }

    entry.tableNode?.focus?.();
  };

  const selectRowByKey = (rowKey: string) => {
    const index = entry.keyIndexMap.get(rowKey);

    if (index === undefined) {
      return;
    }

    selectRowByIndex(index);
  };

  const api: VirtualTableApi<Row> = {
    scrollToIndex(index, alignment = 'start') {
      scrollToIndex(index, alignment);
    },
    scrollToTop() {
      scrollToIndex(0, 'start');
    },
    scrollToBottom() {
      const node = entry.wrapperNode;
      const bodyViewportHeight = Math.max(
        0,
        (viewportHeightState() || entry.viewportHeightHint) - entry.headerHeight
      );
      const bodyTotalHeight = resolveVirtualTotalHeight(
        entry.keys.length,
        entry.rowHeight
      );
      const nextScrollTop = resolveVirtualScrollTopForBottom(
        bodyTotalHeight,
        bodyViewportHeight
      );

      entry.pendingScrollTop = nextScrollTop;
      entry.schedulePendingScrollTop();

      if (node && node.scrollTop !== nextScrollTop) {
        node.scrollTop = nextScrollTop;
      }

      if (scrollTopState() !== nextScrollTop) {
        scrollTopState.set(nextScrollTop);
      }
    },
    getState() {
      const visibleRange = entry.visibleRange;
      const selectedKey = entry.selectedKeyState();
      const scrollTop = entry.pendingScrollTop ?? scrollTopState();

      return {
        count: entry.keys.length,
        rowHeight: entry.rowHeight,
        headerHeight: entry.headerHeight,
        scrollTop,
        viewportHeight: viewportHeightState(),
        totalHeight:
          resolveVirtualTotalHeight(entry.keys.length, entry.rowHeight) +
          entry.headerHeight,
        visibleRange,
        isAtTop: visibleRange.isAtTop,
        isAtBottom: visibleRange.isAtBottom,
        selectedRowKey: selectedKey,
        selectedRowIndex:
          selectedKey === null
            ? -1
            : (entry.keyIndexMap.get(selectedKey) ?? -1),
      };
    },
    getVisibleRange() {
      return entry.visibleRange;
    },
    getRowCount() {
      return entry.keys.length;
    },
    getScrollTop() {
      return entry.pendingScrollTop ?? scrollTopState();
    },
    isAtTop() {
      return entry.visibleRange.isAtTop;
    },
    isAtBottom() {
      return entry.visibleRange.isAtBottom;
    },
    getSelectedRowKey() {
      return entry.selectedKeyState();
    },
    getSelectedRowIndex() {
      const selectedKey = entry.selectedKeyState();

      return selectedKey === null
        ? -1
        : (entry.keyIndexMap.get(selectedKey) ?? -1);
    },
    selectRowByKey(rowKey: string) {
      selectRowByKey(rowKey);
    },
    selectRowByIndex(index: number) {
      selectRowByIndex(index);
    },
    clearSelection() {
      entry.selectedKeyState.set(null);
    },
  };

  entry.scrollTopState = scrollTopState;
  entry.viewportHeightState = viewportHeightState;
  entry.viewportHeightHint = entry.viewportHeightHint ?? 0;
  entry.api = api;
  entry.rootRef = rootRef;
  entry.tableRef = tableRef;
  entry.handleScroll = handleScroll;
  entry.handleResize = handleResize;
  entry.handleKeyDown = handleKeyDown;
  entry.schedulePendingScrollTop = schedulePendingScrollTop;
  entry.resizeObserver = null;
  entry.windowResizeHandler = null;
  entry.wrapperNode = entry.wrapperNode ?? null;
  entry.tableNode = entry.tableNode ?? null;
  entry.userRef = entry.userRef ?? undefined;
  entry.apiRef = entry.apiRef ?? undefined;
  entry.rowHeight = entry.rowHeight ?? 0;
  entry.headerHeight = entry.headerHeight ?? 0;
  entry.overscan = entry.overscan ?? 0;
  entry.columns = entry.columns ?? [];
  entry.rowsRef = entry.rowsRef ?? null;
  entry.keys = entry.keys ?? [];
  entry.keyIndexMap = entry.keyIndexMap ?? new Map<string, number>();
  entry.placements =
    entry.placements ?? new Map<string, VirtualCompositeScopeValue>();
  entry.pendingScrollTop = entry.pendingScrollTop ?? null;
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
  entry.onRowClick = entry.onRowClick ?? undefined;
  entry.getKey = entry.getKey ?? null;

  virtualTableEntries.set(key, entry as VirtualTableEntry<unknown>);
  return entry as VirtualTableEntry<Row>;
}

function getVirtualTableHostName(element: JSXElement | null): string {
  if (!element || typeof element.type !== 'string') {
    return 'div';
  }

  return element.type.toLowerCase();
}

function renderVirtualTableColumns<Row>(
  entry: VirtualTableEntry<Row>,
  columns: readonly VirtualTableColumn<Row>[]
) {
  return columns.map((column) => {
    const width =
      typeof column.width === 'number' ? `${column.width}px` : column.width;

    return (
      <col
        key={column.id}
        {...virtualTableLayoutProps(entry, 'column-width', width, { width })}
      />
    );
  });
}

function renderVirtualTableHeader<Row>(
  entry: VirtualTableEntry<Row>,
  columns: readonly VirtualTableColumn<Row>[]
) {
  const headerHeight = String(entry.headerHeight);
  const headerHeightProps = virtualTableLayoutProps(
    entry,
    'header-height',
    headerHeight,
    {
      'box-sizing': 'border-box',
      height: `${entry.headerHeight}px`,
      'max-height': `${entry.headerHeight}px`,
      overflow: 'hidden',
    }
  );

  return (
    <thead
      data-slot="virtual-table-head"
      {...virtualTableLayoutProps(entry, 'head-layout', 'sticky', {
        position: 'sticky',
        top: 0,
        'z-index': 1,
      })}
    >
      <tr
        aria-rowindex={1}
        data-slot="virtual-table-header-row"
        {...headerHeightProps}
      >
        {columns.map((column) => {
          const width =
            typeof column.width === 'number'
              ? `${column.width}px`
              : column.width;

          return (
            <th
              key={column.id}
              scope="col"
              data-slot="virtual-table-header-cell"
              data-column-id={column.id}
              {...headerHeightProps}
              {...virtualTableLayoutProps(entry, 'column-width', width, {
                width,
              })}
            >
              {column.header}
            </th>
          );
        })}
      </tr>
    </thead>
  );
}

function renderVirtualTableRows<Row>(
  entry: VirtualTableEntry<Row>,
  rows: readonly Row[],
  columns: readonly VirtualTableColumn<Row>[],
  visibleRange: VirtualRange,
  selectedKey: string | null,
  onRowClick: (
    row: Row,
    rowIndex: number,
    rowKey: string,
    event: MouseEvent
  ) => void | undefined,
  parentVirtualIdentity: string | null,
  placementEnabled: boolean,
  rowId: (index: number) => string
) {
  const renderedRows: JSXElement[] = [];

  if (visibleRange.renderStartIndex === -1) {
    return renderedRows;
  }

  const colSpan = Math.max(1, columns.length);

  if (visibleRange.beforeSpacerHeight > 0) {
    renderedRows.push(
      <tr
        key="virtual-table-spacer-before"
        aria-hidden="true"
        data-slot="virtual-table-spacer-row"
      >
        <td
          colSpan={colSpan}
          {...virtualTableLayoutProps(
            entry,
            'spacer-height',
            String(visibleRange.beforeSpacerHeight),
            {
              height: `${visibleRange.beforeSpacerHeight}px`,
              padding: 0,
              border: 0,
            }
          )}
        />
      </tr>
    );
  }

  for (
    let index = visibleRange.renderStartIndex;
    index <= visibleRange.renderEndIndex;
    index += 1
  ) {
    const row = rows[index];
    const rowKey = entry.keys[index];
    const selected = selectedKey === rowKey;

    renderedRows.push(
      <tr
        key={rowKey}
        id={rowId(index)}
        data-slot="virtual-table-row"
        data-row-index={String(index)}
        data-row-key={rowKey}
        data-terminal-row={index === rows.length - 1 ? 'true' : undefined}
        data-askr-virtual-composite={placementEnabled ? 'true' : 'false'}
        data-selected={selected ? 'true' : 'false'}
        aria-rowindex={index + 2}
        aria-selected={selected ? 'true' : 'false'}
        {...virtualTableLayoutProps(
          entry,
          'row-height',
          String(entry.rowHeight),
          {
            height: `${entry.rowHeight}px`,
            overflow: 'hidden',
          }
        )}
        onClick={(event: MouseEvent) => {
          const rowNode =
            event.currentTarget instanceof Element ? event.currentTarget : null;

          if (
            event.defaultPrevented ||
            isVirtualTableInteractiveEventTarget(event, rowNode)
          ) {
            return;
          }

          onRowClick(row, index, rowKey, event);
        }}
      >
        {columns.map((column) => {
          const CellComponent = column.cellComponent;

          return (
            <td
              key={column.id}
              data-slot="virtual-table-cell"
              data-column-id={column.id}
              {...virtualTableLayoutProps(
                entry,
                'cell-height',
                String(entry.rowHeight),
                {
                  'box-sizing': 'border-box',
                  height: `${entry.rowHeight}px`,
                  'max-height': `${entry.rowHeight}px`,
                  overflow: 'hidden',
                  position: 'relative',
                }
              )}
            >
              <div
                data-slot="virtual-table-cell-content"
                {...virtualTableLayoutProps(
                  entry,
                  'cell-content-layout',
                  'clipped',
                  {
                    inset: 0,
                    overflow: 'hidden',
                    position: 'absolute',
                  }
                )}
              >
                <VirtualCompositeIdentityContext
                  value={resolveVirtualTableScope(
                    entry,
                    parentVirtualIdentity,
                    rowKey,
                    column.id,
                    index,
                    placementEnabled
                  )}
                >
                  <CellComponent
                    row={row}
                    rowIndex={index}
                    rowKey={rowKey}
                    column={column}
                    selected={selected}
                  />
                </VirtualCompositeIdentityContext>
              </div>
            </td>
          );
        })}
      </tr>
    );
  }

  if (visibleRange.afterSpacerHeight > 0) {
    renderedRows.push(
      <tr
        key="virtual-table-spacer-after"
        aria-hidden="true"
        data-slot="virtual-table-spacer-row"
      >
        <td
          colSpan={colSpan}
          {...virtualTableLayoutProps(
            entry,
            'spacer-height',
            String(visibleRange.afterSpacerHeight),
            {
              height: `${visibleRange.afterSpacerHeight}px`,
              padding: 0,
              border: 0,
            }
          )}
        />
      </tr>
    );
  }

  return renderedRows;
}

/**
 * Renders a part of `virtual-table`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function VirtualTable<Row>(props: VirtualTableProps<Row>): JSX.Element;
export function VirtualTable<Row>(
  props: VirtualTableAsChildProps<Row>
): JSX.Element;
export function VirtualTable<Row>(
  props: VirtualTableProps<Row> | VirtualTableAsChildProps<Row>
): JSX.Element {
  const {
    asChild = false,
    apiRef,
    children,
    columns,
    defaultSelectedRowKey = null,
    getKey,
    headerHeight: headerHeightProp,
    onRowClick,
    onSelectedRowKeyChange,
    overscan = 0,
    ref,
    rowHeight: rowHeightProp,
    rows,
    selectedRowKey,
    tableWidth,
    tabIndex,
    viewport,
    'aria-describedby': ariaDescribedBy,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    onBlur,
    onFocus,
    onKeyDown,
    onScroll,
    ...wrapperRest
  } = props as (VirtualTableProps<Row> | VirtualTableAsChildProps<Row>) & {
    onScroll?: (event: Event) => void;
  };

  const rowHeight = assertPositiveVirtualHeight(rowHeightProp, 'rowHeight');
  const parentVirtualIdentity = readVirtualCompositeIdentity();
  const virtualCompositeOwner = readVirtualCompositeOwner();
  const layoutNonce = cspNonce();
  const headerHeight = assertPositiveVirtualHeight(
    headerHeightProp,
    'headerHeight'
  );
  const instanceState = state({}) as StateCell<object>;
  const scrollTopState = state(0) as StateCell<number>;
  const viewportHeightState = state(0) as StateCell<number>;
  const committedEntry = getVirtualTableEntry<Row>(
    instanceState(),
    scrollTopState,
    viewportHeightState
  );
  const pendingScrollTopAtRender = committedEntry.pendingScrollTop;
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

  const selectedRowKeyState = state<string | null>(
    defaultSelectedRowKey
  ) as StateCell<string | null>;
  const selectedKeyState = (() => {
    const internalSelectedKey = selectedRowKeyState();

    return selectedRowKey !== undefined ? selectedRowKey : internalSelectedKey;
  }) as StateCell<string | null>;

  selectedKeyState.set = (nextOrUpdater) => {
    const currentSelectedKey =
      selectedRowKey !== undefined ? selectedRowKey : selectedRowKeyState();
    const nextSelectedKey =
      typeof nextOrUpdater === 'function'
        ? nextOrUpdater(currentSelectedKey)
        : nextOrUpdater;

    if (Object.is(currentSelectedKey, nextSelectedKey)) {
      return;
    }

    if (selectedRowKey !== undefined) {
      onSelectedRowKeyChange?.(nextSelectedKey);
      return;
    }

    selectedRowKeyState.set(nextSelectedKey);
    onSelectedRowKeyChange?.(nextSelectedKey);
  };
  const viewportHeightHint = resolveVirtualStyleHeight(wrapperRest.style);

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
  entry.layoutNonce = layoutNonce;
  entry.headerHeight = headerHeight;
  entry.overscan = overscan;
  entry.asChild = asChild;
  entry.onScroll = onScroll;
  entry.columns = columns;
  entry.viewportHeightHint = viewportHeightHint;
  entry.selectedKeyState = selectedKeyState;
  entry.onRowClick = onRowClick;

  let scheduleScroll = false;
  let measureResize = false;
  // Store mutations can change the keys without replacing the rows array.
  const readKeys =
    entry.rowsRef === rows && entry.getKey === getKey && entry.readKeys
      ? entry.readKeys
      : () => rows.map((row, index) => String(getKey(row, index)));
  const keys = derive(readKeys)();
  if (entry.keys !== keys) {
    // Keep proposed keys and placement metadata private until DOM attachment.
    entry = {
      ...entry,
      placements: new Map(entry.placements),
      nextLayoutRules: new Map(entry.nextLayoutRules),
      schedulePendingScrollTop: () => {
        scheduleScroll = true;
      },
      handleResize: () => {
        measureResize = true;
      },
    };
    syncVirtualTableRows(entry, rows, getKey, keys);
  }

  const currentScrollTop = scrollTopState();
  const currentViewportHeight = viewportHeightState() || viewportHeightHint;
  const effectiveScrollTop =
    entry.pendingScrollTop !== null &&
    entry.pendingScrollTop !== currentScrollTop
      ? entry.pendingScrollTop
      : currentScrollTop;
  const bodyViewportHeight = Math.max(0, currentViewportHeight - headerHeight);
  // scrollTop is already measured from the table's top edge. The sticky
  // header reduces the visible body height, but it does not add an offset to
  // the scroll coordinate.
  const bodyScrollTop = effectiveScrollTop;
  const visibleRange = resolveVirtualRange({
    totalCount: rows.length,
    rowHeight,
    scrollTop: bodyScrollTop,
    viewportHeight: bodyViewportHeight,
    overscan,
  });

  entry.visibleRange = visibleRange;

  const tableId = resolveCompoundId(
    'virtual-table',
    wrapperRest.id as string | undefined,
    columns.map((column) => column.id).join(' ')
  );
  const rowId = (index: number) => `${tableId}-row-${index}`;
  const selectedRowKeySnapshot = selectedKeyState();
  const selectedIndex =
    selectedRowKeySnapshot === null
      ? -1
      : (entry.keyIndexMap.get(selectedRowKeySnapshot) ?? -1);
  // Only a mounted row can be the active descendant.
  const activeDescendant =
    selectedIndex >= 0 &&
    selectedIndex >= visibleRange.renderStartIndex &&
    selectedIndex <= visibleRange.renderEndIndex
      ? rowId(selectedIndex)
      : undefined;
  const stateSnapshot = buildVirtualTableState(
    entry,
    visibleRange,
    currentScrollTop,
    currentViewportHeight,
    selectedRowKeySnapshot
  );
  const tableProps = mergeProps(
    {
      ref: entry.tableRef,
      'data-slot': 'virtual-table-table',
      'data-virtual-table-table': 'true',
      role: 'grid',
      'aria-rowcount': String(stateSnapshot.count + 1),
      'aria-colcount': String(columns.length),
      'aria-activedescendant': activeDescendant,
      onKeyDown: entry.handleKeyDown,
    },
    {
      'aria-label': ariaLabel,
      'aria-labelledby': ariaLabelledBy,
      'aria-describedby': ariaDescribedBy,
      tabIndex: (tabIndex ?? 0) as JSX.IntrinsicElements['table']['tabIndex'],
      ...(onKeyDown
        ? {
            onKeyDown: onKeyDown as JSX.IntrinsicElements['table']['onKeyDown'],
          }
        : {}),
      ...(onFocus
        ? { onFocus: onFocus as JSX.IntrinsicElements['table']['onFocus'] }
        : {}),
      ...(onBlur
        ? { onBlur: onBlur as JSX.IntrinsicElements['table']['onBlur'] }
        : {}),
    }
  );

  const columnsMarkup = renderVirtualTableColumns(entry, columns);
  const headerMarkup = renderVirtualTableHeader(entry, columns);

  const rowsMarkup = renderVirtualTableRows(
    entry,
    rows,
    columns,
    visibleRange,
    selectedRowKeySnapshot,
    (row, rowIndex, rowKey, event) => {
      committedEntry.selectedKeyState.set(rowKey);

      if (committedEntry.tableNode) {
        committedEntry.tableNode.focus();
      }

      const visible = committedEntry.visibleRange;

      if (rowIndex < visible.visibleStartIndex) {
        entry.api.scrollToIndex(rowIndex, 'start');
      } else if (rowIndex > visible.visibleEndIndex) {
        entry.api.scrollToIndex(rowIndex, 'end');
      }

      onRowClick?.(row, rowIndex, rowKey, event);
    },
    parentVirtualIdentity,
    virtualCompositeOwner,
    rowId
  );

  const tableBody = (
    <table
      {...tableProps}
      {...virtualTableLayoutProps(entry, 'table-layout', 'fixed', {
        'border-collapse': 'collapse',
        'border-spacing': 0,
        'table-layout': 'fixed',
      })}
    >
      {columnsMarkup.length > 0 ? <colgroup>{columnsMarkup}</colgroup> : null}
      {headerMarkup}
      <tbody data-slot="virtual-table-body">{rowsMarkup}</tbody>
    </table>
  );
  commitVirtualTableLayoutRules(entry);

  const committedIdentity = {
    scrollTopState: entry.scrollTopState,
    viewportHeightState: entry.viewportHeightState,
    rowHeight: entry.rowHeight,
    layoutNonce: entry.layoutNonce,
    headerHeight: entry.headerHeight,
    overscan: entry.overscan,
    asChild: entry.asChild,
    onScroll: entry.onScroll,
    columns: entry.columns,
    viewportHeightHint: entry.viewportHeightHint,
    selectedKeyState: entry.selectedKeyState,
    onRowClick: entry.onRowClick,
    keys: entry.keys,
    keyIndexMap: entry.keyIndexMap,
    rowsRef: entry.rowsRef,
    readKeys,
    getKey: entry.getKey,
    placements: entry.placements,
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
      '[data-slot="virtual-table"]',
      layoutStyleRules.values()
    );
    const pendingScrollTop = committedEntry.pendingScrollTop;
    const pendingScrollChanged = pendingScrollTop !== pendingScrollTopAtRender;
    const restoreScrollTop =
      scrollTopState() === currentScrollTop && !pendingScrollChanged;
    Object.assign(committedEntry, committedIdentity);
    if (pendingScrollChanged)
      committedEntry.pendingScrollTop = pendingScrollTop;
    // Child focus can clamp the viewport before new row and spacer CSS commits.
    // Restore this render's offset only while its logical scroll is still current.
    if (restoreScrollTop && node.scrollTop !== effectiveScrollTop) {
      node.scrollTop = effectiveScrollTop;
    }
    if (scheduleScroll) committedEntry.schedulePendingScrollTop();
    if (measureResize) committedEntry.handleResize();
    if (bindingChanged) {
      attachment.node = node;
      attachment.root = node.getRootNode();
      attachment.binding = bindingRef;
      bindingRef(node);
    }
  };
  const rootProps = mergeProps(wrapperRest, {
    ref: commitRef,
    'data-slot': 'virtual-table',
    'data-virtual-table': 'true',
    'data-viewport': viewport,
    'data-table-width': tableWidth,
    'data-at-top': effectiveScrollTop <= 0 ? 'true' : 'false',
    'data-at-bottom': stateSnapshot.isAtBottom ? 'true' : 'false',
    'data-empty': stateSnapshot.count === 0 ? 'true' : 'false',
  });

  if (asChild) {
    if (!isJsxElement(children)) {
      throw new Error(
        'VirtualTable asChild mode requires a single JSX element host'
      );
    }

    const hostName = getVirtualTableHostName(children);

    if (
      hostName === 'table' ||
      hostName === 'thead' ||
      hostName === 'tbody' ||
      hostName === 'tfoot' ||
      hostName === 'tr' ||
      hostName === 'th' ||
      hostName === 'td' ||
      hostName === 'colgroup'
    ) {
      throw new Error(
        'VirtualTable asChild mode requires a non-table host element'
      );
    }

    return cloneJsxElement(
      children,
      {
        ...(rootProps as Record<string, unknown>),
        'data-virtual-scroll-top': String(currentScrollTop),
        'data-virtual-viewport-height': String(currentViewportHeight),
        'data-virtual-selected-row-key': selectedRowKeySnapshot ?? '',
      },
      tableBody
    );
  }

  return (
    <div
      {...rootProps}
      onScroll={onScroll}
      data-virtual-scroll-top={String(currentScrollTop)}
      data-virtual-viewport-height={String(currentViewportHeight)}
      data-virtual-selected-row-key={selectedRowKeySnapshot ?? ''}
    >
      {tableBody}
    </div>
  );
}
