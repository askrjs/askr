import type { JSX } from '@askrjs/askr/jsx-runtime';
import { Slot } from '@askrjs/askr/foundations/structures';
import {
  composeHandlers,
  composeRefs,
  mergeProps,
  type Ref,
} from '@askrjs/askr/foundations/utilities';
import { resolveCompoundId, resolvePartId } from '../_internal/id';
import {
  cspNonce,
  getSignal,
  readScope,
  defineScope,
  state,
} from '@askrjs/askr';
import {
  dynamicAttributeSelector,
  removeDynamicStyleRuleWhenUnused,
  setDynamicStyleRule,
} from '../_internal/dynamic-style';
import { setInlineStyle } from '../_internal/inline-style';
import type {
  ScrollAreaAsChildProps,
  ScrollAreaCornerProps,
  ScrollAreaProps,
  ScrollAreaScrollbarProps,
  ScrollAreaThumbProps,
  ScrollAreaViewportAsChildProps,
  ScrollAreaViewportProps,
} from './scroll-area.types';

type ScrollAreaRootContextValue = {
  scrollAreaId: string;
  viewportId: string;
  cornerId: string;
  setViewport: (node: HTMLElement | null) => void;
  setViewportId: (id: string | undefined) => string;
  setScrollbar: (
    orientation: 'vertical' | 'horizontal',
    node: HTMLElement | null
  ) => void;
  syncMetrics: () => void;
  metrics: (orientation: 'vertical' | 'horizontal') => ScrollMetrics;
  scroll: (orientation: 'vertical' | 'horizontal', key: string) => boolean;
  press: (orientation: 'vertical' | 'horizontal', event: PointerEvent) => void;
};

type ScrollMetrics = { overflow: boolean; percentage: number };
type ScrollAreaEntry = {
  viewport: HTMLElement | null;
  observer: ResizeObserver | null;
  mutationObserver: MutationObserver | null;
  observedChildren: Set<Element>;
  ownerWindow: (Window & typeof globalThis) | null;
  resizeFrame: number | null;
  cleanupSignal: AbortSignal | null;
  viewportId: string;
  metrics: Record<'vertical' | 'horizontal', ScrollMetrics>;
  scrollbars: Map<'vertical' | 'horizontal', HTMLElement>;
};

function readScrollAreaViewportChildRef(
  children: unknown
): Ref<Element> | undefined {
  if (typeof children !== 'object' || children === null) return undefined;
  return (children as { props?: { ref?: Ref<Element> } }).props?.ref;
}

function omitScrollAreaViewportStateProps<T extends object>(props: T): T {
  let result: T | undefined;
  for (const attribute of ['id', 'role', 'data-slot']) {
    if (!Object.prototype.hasOwnProperty.call(props, attribute)) continue;
    result ??= { ...props };
    delete (result as Record<string, unknown>)[attribute];
  }
  return result ?? props;
}

function omitScrollAreaScrollbarStateProps<T extends object>(props: T): T {
  let result: T | undefined;
  for (const attribute of [
    'id',
    'role',
    'aria-controls',
    'aria-orientation',
    'aria-valuemin',
    'aria-valuemax',
    'aria-valuenow',
    'aria-disabled',
    'data-slot',
    'data-orientation',
    'data-state',
    'tabIndex',
  ]) {
    if (!Object.prototype.hasOwnProperty.call(props, attribute)) continue;
    result ??= { ...props };
    delete (result as Record<string, unknown>)[attribute];
  }
  return result ?? props;
}

function scrollbarRule(scrollbar: HTMLElement) {
  return {
    key: `scroll-area:${scrollbar.id}`,
    selector: dynamicAttributeSelector('id', scrollbar.id),
  };
}

/** Scrolls the viewport with the thumb until the pointer lets go of it. */
function dragThumb(
  viewport: HTMLElement,
  scrollbar: HTMLElement,
  thumb: Element,
  vertical: boolean,
  rtl: boolean,
  start: PointerEvent
) {
  const style =
    scrollbar.ownerDocument.defaultView!.getComputedStyle(scrollbar);
  const barRect = scrollbar.getBoundingClientRect();
  const thumbRect = thumb.getBoundingClientRect();
  const travel = vertical
    ? barRect.height -
      thumbRect.height -
      (parseFloat(style.paddingTop) || 0) -
      (parseFloat(style.paddingBottom) || 0)
    : barRect.width -
      thumbRect.width -
      (parseFloat(style.paddingLeft) || 0) -
      (parseFloat(style.paddingRight) || 0);
  const maximum = vertical
    ? viewport.scrollHeight - viewport.clientHeight
    : viewport.scrollWidth - viewport.clientWidth;
  if (travel <= 0) return;
  const origin = vertical ? viewport.scrollTop : Math.abs(viewport.scrollLeft);
  const startPointer = vertical ? start.clientY : start.clientX;
  const move = (event: PointerEvent) => {
    if (event.pointerId !== start.pointerId) return;
    const distance = (vertical ? event.clientY : event.clientX) - startPointer;
    const next = Math.min(
      maximum,
      Math.max(0, origin + ((rtl ? -distance : distance) * maximum) / travel)
    );
    if (vertical) viewport.scrollTop = next;
    else viewport.scrollLeft = rtl ? -next : next;
  };
  const end = (event: PointerEvent) => {
    if (event.pointerId !== start.pointerId) return;
    scrollbar.removeEventListener('pointermove', move);
    scrollbar.removeEventListener('pointerup', end);
    scrollbar.removeEventListener('pointercancel', end);
    scrollbar.removeEventListener('lostpointercapture', end);
  };
  try {
    scrollbar.setPointerCapture(start.pointerId);
  } catch {
    // Without capture the drag lasts while the pointer is over the scrollbar.
  }
  scrollbar.addEventListener('pointermove', move);
  scrollbar.addEventListener('pointerup', end);
  scrollbar.addEventListener('pointercancel', end);
  scrollbar.addEventListener('lostpointercapture', end);
}

const ScrollAreaRootContext = defineScope<ScrollAreaRootContextValue | null>(
  null
);
const ScrollAreaScrollbarContext = defineScope<{
  orientation: 'vertical' | 'horizontal';
  thumbId: string;
} | null>(null);

function readScrollAreaRootContext(): ScrollAreaRootContextValue {
  const context = readScope(ScrollAreaRootContext);

  if (!context) {
    throw new Error('ScrollArea components must be used within <ScrollArea>');
  }

  return context;
}

/**
 * Renders a part of `scroll-area`.
 */
export function ScrollArea(props: ScrollAreaProps): JSX.Element;
export function ScrollArea(props: ScrollAreaAsChildProps): JSX.Element;
export function ScrollArea(props: ScrollAreaProps | ScrollAreaAsChildProps) {
  const { children, id } = props;
  const scrollAreaId = resolveCompoundId('scroll-area', id, children);
  const viewportId = resolvePartId(scrollAreaId, 'viewport');
  const cornerId = resolvePartId(scrollAreaId, 'corner');
  const nonce = cspNonce();
  const entry = state<ScrollAreaEntry>({
    viewport: null,
    observer: null,
    mutationObserver: null,
    observedChildren: new Set(),
    ownerWindow: null,
    resizeFrame: null,
    cleanupSignal: null,
    viewportId,
    metrics: {
      vertical: { overflow: false, percentage: 0 },
      horizontal: { overflow: false, percentage: 0 },
    },
    scrollbars: new Map(),
  })();

  const syncMetrics = () => {
    const viewport = entry.viewport;
    if (!viewport) {
      return;
    }
    const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const maxLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    const direction =
      viewport.ownerDocument.defaultView?.getComputedStyle(viewport).direction;
    const horizontalOffset =
      direction === 'rtl' ? -viewport.scrollLeft : viewport.scrollLeft;
    const nextVertical = {
      overflow: maxTop > 0,
      percentage: maxTop > 0 ? (viewport.scrollTop / maxTop) * 100 : 0,
    };
    const nextHorizontal = {
      overflow: maxLeft > 0,
      percentage:
        maxLeft > 0
          ? (Math.min(maxLeft, Math.max(0, horizontalOffset)) / maxLeft) * 100
          : 0,
    };
    entry.metrics.vertical = nextVertical;
    entry.metrics.horizontal = nextHorizontal;
    for (const orientation of ['vertical', 'horizontal'] as const) {
      const scrollbar = entry.scrollbars.get(orientation);
      const metrics = entry.metrics[orientation];
      if (!scrollbar) {
        continue;
      }
      scrollbar.setAttribute('aria-controls', viewport.id || entry.viewportId);
      scrollbar.setAttribute(
        'aria-valuenow',
        String(Math.round(metrics.percentage))
      );
      scrollbar.setAttribute(
        'aria-disabled',
        metrics.overflow ? 'false' : 'true'
      );
      scrollbar.tabIndex = metrics.overflow ? 0 : -1;
      scrollbar.dataset.state = metrics.overflow ? 'visible' : 'hidden';

      const vertical = orientation === 'vertical';
      const client = vertical ? viewport.clientHeight : viewport.clientWidth;
      const content = vertical ? viewport.scrollHeight : viewport.scrollWidth;
      const rule = scrollbarRule(scrollbar);
      const declarations = {
        '--ak-scroll-area-thumb-size': `${metrics.overflow ? (client / content) * 100 : 100}%`,
        '--ak-scroll-area-position': metrics.percentage / 100,
      };
      setDynamicStyleRule(rule.key, rule.selector, declarations, nonce);
      setInlineStyle(scrollbar, declarations);
    }
  };

  const scheduleMetricsSync = () => {
    const ownerWindow = entry.ownerWindow;
    if (!ownerWindow) {
      queueMicrotask(syncMetrics);
      return;
    }
    if (entry.resizeFrame !== null) {
      ownerWindow.cancelAnimationFrame(entry.resizeFrame);
    }
    entry.resizeFrame = ownerWindow.requestAnimationFrame(() => {
      entry.resizeFrame = null;
      syncMetrics();
    });
  };

  const setViewport = (node: HTMLElement | null) => {
    if (entry.viewport === node) {
      queueMicrotask(syncMetrics);
      return;
    }
    entry.observer?.disconnect();
    entry.mutationObserver?.disconnect();
    entry.observer = null;
    entry.mutationObserver = null;
    entry.observedChildren.clear();
    if (entry.resizeFrame !== null) {
      entry.ownerWindow?.cancelAnimationFrame(entry.resizeFrame);
      entry.resizeFrame = null;
    }
    entry.viewport = node;
    entry.ownerWindow = node?.ownerDocument.defaultView ?? null;
    if (!node) {
      entry.viewportId = viewportId;
      return;
    }
    entry.viewportId = node.id || entry.viewportId || viewportId;
    queueMicrotask(syncMetrics);

    const ownerWindow = entry.ownerWindow;
    if (!ownerWindow) return;

    const ResizeObserverCtor = ownerWindow.ResizeObserver;
    if (typeof ResizeObserverCtor !== 'undefined') {
      entry.observer = new ResizeObserverCtor(scheduleMetricsSync);
      entry.observer.observe(node);

      const syncObservedChildren = () => {
        const observer = entry.observer;
        if (!observer || entry.viewport !== node) return;
        const nextChildren = new Set(Array.from(node.children));
        for (const child of entry.observedChildren) {
          if (nextChildren.has(child)) continue;
          observer.unobserve(child);
          entry.observedChildren.delete(child);
        }
        for (const child of nextChildren) {
          if (entry.observedChildren.has(child)) continue;
          observer.observe(child);
          entry.observedChildren.add(child);
        }
      };

      syncObservedChildren();
      const MutationObserverCtor = ownerWindow.MutationObserver;
      if (typeof MutationObserverCtor !== 'undefined') {
        entry.mutationObserver = new MutationObserverCtor((records) => {
          if (records.some((record) => record.type === 'childList')) {
            syncObservedChildren();
          }
          scheduleMetricsSync();
        });
        entry.mutationObserver.observe(node, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }
    }
  };

  const signal = getSignal();
  if (entry.cleanupSignal !== signal) {
    entry.cleanupSignal = signal;
    signal.addEventListener(
      'abort',
      () => {
        entry.observer?.disconnect();
        entry.mutationObserver?.disconnect();
        if (entry.resizeFrame !== null) {
          entry.ownerWindow?.cancelAnimationFrame(entry.resizeFrame);
        }
        entry.observer = null;
        entry.mutationObserver = null;
        entry.observedChildren.clear();
        entry.ownerWindow = null;
        entry.resizeFrame = null;
        entry.viewport = null;
        entry.viewportId = viewportId;
        for (const scrollbar of entry.scrollbars.values()) {
          const rule = scrollbarRule(scrollbar);
          removeDynamicStyleRuleWhenUnused(rule.key, rule.selector);
        }
        entry.scrollbars.clear();
      },
      { once: true }
    );
  }

  const rootContext: ScrollAreaRootContextValue = {
    scrollAreaId,
    get viewportId() {
      return entry.viewportId;
    },
    cornerId,
    setViewport,
    setViewportId: (id) => {
      entry.viewportId = id || viewportId;
      return entry.viewportId;
    },
    setScrollbar: (orientation, node) => {
      if (node) {
        entry.scrollbars.set(orientation, node);
        queueMicrotask(syncMetrics);
      } else {
        const previous = entry.scrollbars.get(orientation);
        if (previous) {
          const rule = scrollbarRule(previous);
          removeDynamicStyleRuleWhenUnused(rule.key, rule.selector);
        }
        entry.scrollbars.delete(orientation);
      }
    },
    syncMetrics,
    metrics: (orientation) => entry.metrics[orientation],
    scroll: (orientation, key) => {
      const viewport = entry.viewport;
      if (!viewport) {
        return false;
      }
      const vertical = orientation === 'vertical';
      const rtl =
        !vertical &&
        viewport.ownerDocument.defaultView?.getComputedStyle(viewport)
          .direction === 'rtl';
      const current = vertical
        ? viewport.scrollTop
        : rtl
          ? -viewport.scrollLeft
          : viewport.scrollLeft;
      const viewportSize = vertical
        ? viewport.clientHeight
        : viewport.clientWidth;
      const maximum = vertical
        ? viewport.scrollHeight - viewport.clientHeight
        : viewport.scrollWidth - viewport.clientWidth;
      const delta =
        key === 'ArrowUp'
          ? -40
          : key === 'ArrowDown'
            ? 40
            : key === 'ArrowLeft'
              ? rtl
                ? 40
                : -40
              : key === 'ArrowRight'
                ? rtl
                  ? -40
                  : 40
                : key === 'PageUp'
                  ? -viewportSize
                  : key === 'PageDown'
                    ? viewportSize
                    : null;
      const next =
        key === 'Home'
          ? 0
          : key === 'End'
            ? maximum
            : delta === null
              ? null
              : current + delta;
      if (next === null) {
        return false;
      }
      if (vertical) {
        viewport.scrollTop = next;
      } else {
        viewport.scrollLeft = rtl ? -next : next;
      }
      syncMetrics();
      return true;
    },
    press: (orientation, event) => {
      const viewport = entry.viewport;
      const scrollbar = event.currentTarget as HTMLElement;
      const thumb = scrollbar.querySelector('[data-slot="scroll-area-thumb"]');
      if (!viewport || !thumb || !entry.metrics[orientation].overflow) return;
      // Keep the press from selecting text; that also prevents native focus.
      event.preventDefault();
      scrollbar.focus({ preventScroll: true });

      const vertical = orientation === 'vertical';
      const rtl =
        !vertical &&
        viewport.ownerDocument.defaultView?.getComputedStyle(viewport)
          .direction === 'rtl';
      if (thumb.contains(event.target as Node)) {
        dragThumb(viewport, scrollbar, thumb, vertical, rtl, event);
        return;
      }
      // A press beside the thumb pages towards the pointer.
      const rect = thumb.getBoundingClientRect();
      const past = vertical
        ? event.clientY > rect.bottom
        : event.clientX > rect.right;
      const short = vertical
        ? event.clientY < rect.top
        : event.clientX < rect.left;
      if (!past && !short) return;
      rootContext.scroll(orientation, past !== rtl ? 'PageDown' : 'PageUp');
    },
  };

  return (
    <ScrollAreaRootContext value={rootContext}>
      {children as JSX.Element}
    </ScrollAreaRootContext>
  );
}

/**
 * Renders a part of `scroll-area`.
 */
export function ScrollAreaViewport(props: ScrollAreaViewportProps): JSX.Element;
export function ScrollAreaViewport(
  props: ScrollAreaViewportAsChildProps
): JSX.Element;
export function ScrollAreaViewport(
  props: (ScrollAreaViewportProps | ScrollAreaViewportAsChildProps) & {
    style?: unknown;
  }
) {
  const { asChild, children, ref, style: _style, ...rest } = props;
  const root = readScrollAreaRootContext();
  const viewportId = root.setViewportId((rest as { id?: string }).id);
  const childRef = asChild
    ? readScrollAreaViewportChildRef(children)
    : undefined;
  const finalProps = mergeProps(
    {
      ref: composeRefs(
        ref as Ref<HTMLElement> | undefined,
        childRef as Ref<HTMLElement> | undefined,
        (node: HTMLElement | null) => {
          root.setViewport(node);
        }
      ),
      id: viewportId,
      role: 'region',
      tabIndex: 0,
      'data-slot': 'scroll-area-viewport',
      onScroll: () => root.syncMetrics(),
    },
    omitScrollAreaViewportStateProps(rest)
  );

  if (asChild) {
    return <Slot asChild {...finalProps} children={children} />;
  }

  return <div {...finalProps}>{children}</div>;
}

/**
 * Renders the `scroll-area-scrollbar` part of `scroll-area` with `role="scrollbar"`.
 */
export function ScrollAreaScrollbar(
  props: ScrollAreaScrollbarProps
): JSX.Element {
  const {
    children,
    orientation = 'vertical',
    ref,
    onKeyDown,
    onPointerDown,
    style: _style,
    ...rest
  } = props;
  const root = readScrollAreaRootContext();
  const metrics = root.metrics(orientation);
  const scrollbarIdProp = (rest as { id?: string }).id;
  const scrollbarId = resolvePartId(
    root.scrollAreaId,
    `scrollbar-${orientation}`
  );
  const thumbId = resolvePartId(root.scrollAreaId, `thumb-${orientation}`);
  const finalProps = mergeProps(
    {
      ref: composeRefs(ref, (node: HTMLElement | null) =>
        root.setScrollbar(orientation, node)
      ),
      id: scrollbarIdProp ?? scrollbarId,
      role: 'scrollbar',
      'aria-controls': root.viewportId,
      'aria-orientation': orientation,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': String(Math.round(metrics.percentage)),
      'aria-disabled': metrics.overflow ? undefined : 'true',
      tabIndex: metrics.overflow ? 0 : -1,
      'data-slot': 'scroll-area-scrollbar',
      'data-orientation': orientation,
      'data-state': metrics.overflow ? 'visible' : 'hidden',
      onPointerDown: composeHandlers(
        typeof onPointerDown === 'function'
          ? (onPointerDown as (event: PointerEvent) => void)
          : undefined,
        (event: PointerEvent) => {
          if (event.defaultPrevented || event.button !== 0) return;
          root.press(orientation, event);
        }
      ),
      onKeyDown: composeHandlers(
        typeof onKeyDown === 'function'
          ? (onKeyDown as (event: KeyboardEvent) => void)
          : undefined,
        (event: KeyboardEvent) => {
          if (event.defaultPrevented) {
            return;
          }
          const orientationKey =
            orientation === 'vertical'
              ? ['ArrowUp', 'ArrowDown']
              : ['ArrowLeft', 'ArrowRight'];
          if (
            !orientationKey.includes(event.key) &&
            !['PageUp', 'PageDown', 'Home', 'End'].includes(event.key)
          ) {
            return;
          }
          if (root.scroll(orientation, event.key)) {
            event.preventDefault();
          }
        }
      ),
    },
    omitScrollAreaScrollbarStateProps(rest)
  );

  return (
    <ScrollAreaScrollbarContext value={{ orientation, thumbId }}>
      <div {...finalProps}>{children}</div>
    </ScrollAreaScrollbarContext>
  );
}

/**
 * Renders the `scroll-area-thumb` part of `scroll-area`.
 */
export function ScrollAreaThumb(props: ScrollAreaThumbProps): JSX.Element {
  const { children, ref, style: _style, ...rest } = props;
  readScrollAreaRootContext();
  const scrollbar = readScope(ScrollAreaScrollbarContext);
  if (!scrollbar) {
    throw new Error(
      'ScrollAreaThumb must be used within <ScrollAreaScrollbar>'
    );
  }
  const finalProps = mergeProps(rest, {
    ref,
    id: scrollbar.thumbId,
    'data-slot': 'scroll-area-thumb',
  });

  return <div {...finalProps}>{children}</div>;
}

/**
 * Renders the `scroll-area-corner` part of `scroll-area`.
 */
export function ScrollAreaCorner(props: ScrollAreaCornerProps): JSX.Element {
  const { children, ref, style: _style, ...rest } = props;
  const root = readScrollAreaRootContext();
  const finalProps = mergeProps(rest, {
    ref,
    id: root.cornerId,
    'data-slot': 'scroll-area-corner',
    'aria-hidden': 'true',
  });

  return <div {...finalProps}>{children}</div>;
}
