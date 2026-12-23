import {
  dynamicAttributeSelector,
  prepareDynamicStyleRule,
  removeDynamicStyleRule,
  setDynamicStyleRule,
} from '../dynamic-style';
import { getOverlayNonce } from './nonce';
import { overlayNodes, getOverlayNodes } from './portal';
import { overlayStyleKey } from './style-key';
import type { OverlayAlign, OverlayIdentity, OverlaySide } from './types';
import { OVERLAY_Z_INDEX, resolveOverlayStackZIndex } from './z-index';
import type { OverlayZIndex } from './z-index';

export function primeOverlayStackNode(
  identity: OverlayIdentity,
  part: 'backdrop',
  domId: string,
  requested: OverlayZIndex
) {
  const attribute = 'data-askr-overlay-stack-id';
  const styleKey = `${overlayStyleKey(identity)}:stack:${part}`;
  const nodes = overlayNodes.get(identity);
  return prepareDynamicStyleRule(
    styleKey,
    dynamicAttributeSelector(attribute, domId),
    { 'z-index': resolveOverlayStackZIndex(identity, requested, part) },
    getOverlayNonce(identity),
    nodes?.content?.ownerDocument ?? nodes?.trigger?.ownerDocument
  );
}

type OverlayPositionMode = 'anchored' | 'centered';

type OverlayPositionOptions = {
  mode?: OverlayPositionMode;
  side?: OverlaySide;
  align?: OverlayAlign;
  sideOffset?: number;
  matchTriggerWidth?: boolean;
  viewportPadding?: number;
  zIndex?: OverlayZIndex;
};

type OverlayPositionDeclarations = Record<string, number | string | undefined>;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

// Geometry APIs include CSS zoom, while fixed-position CSS lengths do not.
// Use the content's effective zoom: a portaled trigger can have another zoom.
function contentZoom(
  content: HTMLElement,
  ownerWindow: Window & typeof globalThis
): number {
  const nativeZoom = content.currentCSSZoom;
  if (Number.isFinite(nativeZoom) && nativeZoom > 0) return nativeZoom;

  let zoom = 1;
  let node: Element | null = content;
  while (node) {
    const ownZoom = Number(ownerWindow.getComputedStyle(node).zoom);
    // CSS zoom: 0 has the same used value as 1.
    if (Number.isFinite(ownZoom) && ownZoom > 0) zoom *= ownZoom;
    if (node.assignedSlot) {
      node = node.assignedSlot;
    } else if (node.parentElement) {
      node = node.parentElement;
    } else {
      const root = node.getRootNode();
      node =
        root.nodeType === 11 && 'host' in root
          ? (root as ShadowRoot).host
          : null;
    }
  }
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

function rectInContentSpace(rect: DOMRect, zoom: number): DOMRect {
  return new DOMRect(
    rect.left / zoom,
    rect.top / zoom,
    rect.width / zoom,
    rect.height / zoom
  );
}

function resolveAnchoredSide(
  side: OverlaySide,
  triggerRect: DOMRect,
  contentRect: DOMRect,
  viewportWidth: number,
  viewportHeight: number,
  offset: number,
  padding: number
): OverlaySide {
  const available = {
    top: triggerRect.top - padding - offset,
    right: viewportWidth - triggerRect.right - padding - offset,
    bottom: viewportHeight - triggerRect.bottom - padding - offset,
    left: triggerRect.left - padding - offset,
  };

  if (
    side === 'bottom' &&
    available.bottom < contentRect.height &&
    available.top > available.bottom
  ) {
    return 'top';
  }

  if (
    side === 'top' &&
    available.top < contentRect.height &&
    available.bottom > available.top
  ) {
    return 'bottom';
  }

  if (
    side === 'right' &&
    available.right < contentRect.width &&
    available.left > available.right
  ) {
    return 'left';
  }

  if (
    side === 'left' &&
    available.left < contentRect.width &&
    available.right > available.left
  ) {
    return 'right';
  }

  return side;
}

function resolveAlignedOffset(
  align: OverlayAlign,
  start: number,
  end: number,
  size: number,
  reverse: boolean = false
) {
  if (align === 'center') {
    return start + (end - start) / 2 - size / 2;
  }

  if (align === (reverse ? 'start' : 'end')) {
    return end - size;
  }

  return start;
}

function applyAnchoredPosition(
  trigger: HTMLElement,
  content: HTMLElement,
  options: Required<OverlayPositionOptions>,
  ownerWindow: Window & typeof globalThis
): OverlayPositionDeclarations {
  const zoom = contentZoom(content, ownerWindow);
  const viewportWidth = ownerWindow.innerWidth / zoom;
  const viewportHeight = ownerWindow.innerHeight / zoom;
  const triggerRect = rectInContentSpace(trigger.getBoundingClientRect(), zoom);
  const contentRect = rectInContentSpace(content.getBoundingClientRect(), zoom);
  const contentWidth = options.matchTriggerWidth
    ? Math.max(contentRect.width, triggerRect.width)
    : contentRect.width;
  const availableWidth = Math.max(
    0,
    viewportWidth - options.viewportPadding * 2
  );
  const availableHeight = Math.max(
    0,
    viewportHeight - options.viewportPadding * 2
  );
  const resolvedSide = resolveAnchoredSide(
    options.side,
    triggerRect,
    { width: contentWidth, height: contentRect.height } as DOMRect,
    viewportWidth,
    viewportHeight,
    options.sideOffset,
    options.viewportPadding
  );

  let left = 0;
  let top = 0;

  if (resolvedSide === 'top' || resolvedSide === 'bottom') {
    left = resolveAlignedOffset(
      options.align,
      triggerRect.left,
      triggerRect.right,
      contentWidth,
      ownerWindow.getComputedStyle(trigger).direction === 'rtl'
    );
    top =
      resolvedSide === 'bottom'
        ? triggerRect.bottom + options.sideOffset
        : triggerRect.top - contentRect.height - options.sideOffset;
  } else {
    top = resolveAlignedOffset(
      options.align,
      triggerRect.top,
      triggerRect.bottom,
      contentRect.height
    );
    left =
      resolvedSide === 'right'
        ? triggerRect.right + options.sideOffset
        : triggerRect.left - contentWidth - options.sideOffset;
  }

  const maxLeft = Math.max(
    options.viewportPadding,
    viewportWidth - contentWidth - options.viewportPadding
  );
  const maxTop = Math.max(
    options.viewportPadding,
    viewportHeight - contentRect.height - options.viewportPadding
  );

  // Positioning can run while the commit that rendered the content is still
  // being applied. Hydration compares the markup at the end of that commit, so
  // the resolved side lands a microtask later, still ahead of the next paint.
  queueMicrotask(() => {
    content.dataset.side = resolvedSide;
  });

  return {
    position: 'fixed',
    inset: 'auto',
    margin: '0',
    '--ak-overlay-available-width': `${Math.round(availableWidth)}px`,
    '--ak-overlay-available-height': `${Math.round(availableHeight)}px`,
    left: `${Math.round(clamp(left, options.viewportPadding, maxLeft))}px`,
    top: `${Math.round(clamp(top, options.viewportPadding, maxTop))}px`,
    'min-width': options.matchTriggerWidth
      ? `${Math.round(triggerRect.width)}px`
      : undefined,
  };
}

function applyCenteredPosition(
  content: HTMLElement,
  options: Required<OverlayPositionOptions>,
  ownerWindow: Window & typeof globalThis
): OverlayPositionDeclarations {
  const zoom = contentZoom(content, ownerWindow);
  const viewportWidth = ownerWindow.innerWidth / zoom;
  const viewportHeight = ownerWindow.innerHeight / zoom;
  const contentRect = rectInContentSpace(content.getBoundingClientRect(), zoom);
  const style = ownerWindow.getComputedStyle(content);
  const measureFromLayoutBox =
    style.transform !== 'none' || style.scale !== 'none';
  const contentWidth =
    measureFromLayoutBox && content.offsetWidth
      ? content.offsetWidth
      : contentRect.width;
  const contentHeight =
    measureFromLayoutBox && content.offsetHeight
      ? content.offsetHeight
      : contentRect.height;
  const maxWidth = Math.max(0, viewportWidth - options.viewportPadding * 2);
  const maxHeight = Math.max(0, viewportHeight - options.viewportPadding * 2);
  const maxLeft = Math.max(
    options.viewportPadding,
    viewportWidth - contentWidth - options.viewportPadding
  );
  const maxTop = Math.max(
    options.viewportPadding,
    viewportHeight - contentHeight - options.viewportPadding
  );

  return {
    position: 'fixed',
    inset: 'auto',
    margin: '0',
    '--ak-overlay-available-width': `${Math.round(maxWidth)}px`,
    '--ak-overlay-available-height': `${Math.round(maxHeight)}px`,
    'max-width': `${Math.round(maxWidth)}px`,
    'max-height': `${Math.round(maxHeight)}px`,
    left: `${Math.round(
      clamp(
        (viewportWidth - contentWidth) / 2,
        options.viewportPadding,
        maxLeft
      )
    )}px`,
    top: `${Math.round(
      clamp(
        (viewportHeight - contentHeight) / 2,
        options.viewportPadding,
        maxTop
      )
    )}px`,
  };
}

function clearOverlayPositionEffects(identity: OverlayIdentity) {
  const nodes = overlayNodes.get(identity);

  nodes?.releasePosition?.();
  if (nodes) nodes.releasePosition = undefined;
  if (!nodes?.cleanup) {
    return;
  }

  nodes.cleanup();
  nodes.cleanup = undefined;
}

export function clearOverlayPosition(identity: OverlayIdentity) {
  const nodes = overlayNodes.get(identity);
  if (nodes && !nodes.content) {
    queueMicrotask(() => {
      if (!nodes.content) clearOverlayPositionEffects(identity);
    });
    return;
  }
  if (
    nodes?.releasePosition &&
    nodes.content?.dataset.motionPhase === 'exiting'
  )
    return;
  clearOverlayPositionEffects(identity);
}

export function primeOverlayPosition(
  identity: OverlayIdentity,
  domId: string,
  zIndex: OverlayZIndex
) {
  const resolvedZIndex = resolveOverlayStackZIndex(identity, zIndex);
  const nodes = overlayNodes.get(identity);
  setDynamicStyleRule(
    overlayStyleKey(identity),
    dynamicAttributeSelector('data-askr-overlay-id', domId),
    {
      position: 'fixed',
      inset: 'auto',
      margin: '0',
      'z-index': resolvedZIndex,
    },
    getOverlayNonce(identity),
    nodes?.content?.ownerDocument ?? nodes?.trigger?.ownerDocument
  );
}

export function syncOverlayPosition(
  identity: OverlayIdentity,
  domId: string,
  options: OverlayPositionOptions = {}
) {
  if (typeof window === 'undefined') {
    return;
  }

  const nodes = getOverlayNodes(identity);
  clearOverlayPositionEffects(identity);

  if (!nodes.content) {
    return;
  }
  const positionedContent = nodes.content;
  const ownerDocument = positionedContent.ownerDocument;
  const ownerWindow = ownerDocument.defaultView;
  if (!ownerWindow) return;
  const selectorAttribute = positionedContent.id
    ? { name: 'id', value: positionedContent.id }
    : { name: 'data-askr-overlay-id', value: domId };
  const selector = dynamicAttributeSelector(
    selectorAttribute.name,
    selectorAttribute.value
  );
  const mode = options.mode ?? 'anchored';
  const resolvedOptions: Required<OverlayPositionOptions> = {
    mode,
    side: options.side ?? 'bottom',
    align: options.align ?? 'start',
    sideOffset: options.sideOffset ?? 0,
    matchTriggerWidth: options.matchTriggerWidth ?? false,
    viewportPadding: options.viewportPadding ?? 12,
    zIndex:
      options.zIndex ??
      (mode === 'centered' ? OVERLAY_Z_INDEX.modal : OVERLAY_Z_INDEX.popover),
  };

  let frame = 0;
  let resizeObserver: ResizeObserver | null = null;

  const update = () => {
    const { trigger } = nodes;

    if (nodes.content !== positionedContent) {
      return;
    }

    const content = positionedContent;
    if (selectorAttribute.name === 'data-askr-overlay-id') {
      content.setAttribute(selectorAttribute.name, selectorAttribute.value);
    }

    const position =
      resolvedOptions.mode === 'centered'
        ? content.dataset.slot === 'sheet-content'
          ? { position: 'fixed' }
          : applyCenteredPosition(content, resolvedOptions, ownerWindow)
        : trigger
          ? applyAnchoredPosition(
              trigger,
              content,
              resolvedOptions,
              ownerWindow
            )
          : null;

    if (position) {
      setDynamicStyleRule(
        overlayStyleKey(identity),
        selector,
        {
          ...position,
          'z-index': resolveOverlayStackZIndex(
            identity,
            resolvedOptions.zIndex
          ),
        },
        getOverlayNonce(identity),
        ownerDocument
      );
    }
  };

  const scheduleUpdate = () => {
    if (frame) {
      ownerWindow.cancelAnimationFrame(frame);
    }

    frame = ownerWindow.requestAnimationFrame(() => {
      frame = 0;
      update();
    });
  };

  nodes.updatePosition = update;
  update();
  scheduleUpdate();
  ownerWindow.addEventListener('resize', scheduleUpdate);
  ownerWindow.addEventListener('scroll', scheduleUpdate, true);

  const ResizeObserverCtor = ownerWindow.ResizeObserver;
  if (typeof ResizeObserverCtor !== 'undefined') {
    resizeObserver = new ResizeObserverCtor(() => {
      scheduleUpdate();
    });

    if (nodes.trigger) {
      resizeObserver.observe(nodes.trigger);
    }

    resizeObserver.observe(positionedContent);
  }

  nodes.cleanup = () => {
    if (nodes.updatePosition === update) nodes.updatePosition = undefined;
    if (frame) {
      ownerWindow.cancelAnimationFrame(frame);
      frame = 0;
    }

    ownerWindow.removeEventListener('resize', scheduleUpdate);
    ownerWindow.removeEventListener('scroll', scheduleUpdate, true);
    resizeObserver?.disconnect();
    resizeObserver = null;
    const release = () => {
      if (selectorAttribute.name === 'data-askr-overlay-id')
        positionedContent.removeAttribute(selectorAttribute.name);
      removeDynamicStyleRule(overlayStyleKey(identity), ownerDocument);
    };
    // Stop measuring immediately, but keep the last committed coordinates through exit.
    if (
      positionedContent.dataset.motionPhase === 'exiting' &&
      nodes.content === positionedContent
    ) {
      nodes.releasePosition = release;
    } else release();
  };
}
