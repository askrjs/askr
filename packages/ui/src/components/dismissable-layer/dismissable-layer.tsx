import type { JSX } from '@askrjs/askr/jsx-runtime';
import { Slot } from '@askrjs/askr/foundations/structures';
import {
  composeRefs,
  mergeProps,
  type Ref,
} from '@askrjs/askr/foundations/utilities';
import { getSignal, state } from '@askrjs/askr';
import { resolveCompoundId } from '../_internal/id';
import type {
  DismissableLayerAsChildProps,
  DismissableLayerProps,
} from './dismissable-layer.types';

type LayerEntry = {
  node: Element | null;
  getTriggerNode?: () => HTMLElement | null;
  unregister: (() => void) | null;
  unregisterDocumentListeners: (() => void) | null;
  isTop: (() => boolean) | null;
  setNode: (node: Element | null) => void;
  handleKeyDown: (event: KeyboardEvent) => void;
  handlePointerDownCapture: (event: PointerEvent) => void;
  lastEscapeEvent: KeyboardEvent | null;
  lastOutsidePointerEvent: PointerEvent | null;
  disabled: boolean;
  disableOutsidePointerEvents: boolean;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onPointerDownOutside?: (event: PointerEvent) => void;
  onInteractOutside?: (event: Event) => void;
  onDismiss?: () => void;
  cleanupSignal: AbortSignal | null;
};

const layerEntries = new Map<object, LayerEntry>();

/**
 * Mounted layers mapped to their registration order. A later registration is
 * above an earlier one, except that a layer nested inside another layer's
 * element is always above that ancestor: nested refs attach child-first, so
 * registration order alone would put the outer layer on top.
 */
const mountedLayers = new Map<LayerEntry, number>();
let nextLayerOrder = 1;

// Preventing pointerdown alone leaves the following click (and its default
// action) intact. The layer may already be gone by then. Guard just this
// pointer sequence and leave keyboard and programmatic clicks alone.
function guardOutsidePress(owner: Document, down: PointerEvent) {
  const view = owner.defaultView;
  if (down.button !== 0 || !view) return;
  const pointerId = down.pointerId;
  const controller = new view.AbortController();
  const options = { capture: true, signal: controller.signal };
  const release = () => controller.abort();
  owner.addEventListener(
    'pointerup',
    (up) => {
      if (up.pointerId !== pointerId) return;
      up.preventDefault();
      up.stopPropagation();
    },
    options
  );
  owner.addEventListener(
    'click',
    (click) => {
      if (!click.detail) return;
      release();
      click.preventDefault();
      click.stopPropagation();
    },
    options
  );
  // A touch click can arrive a task after pointerup. A new press or a
  // cancelled gesture ends this guard even if there was no click.
  owner.addEventListener('pointercancel', release, options);
  owner.addEventListener('pointerdown', release, options);
  view.addEventListener('blur', release, { signal: controller.signal });
}

function shouldBlockPointerEvent(event: PointerEvent): boolean {
  const path = event.composedPath();
  const targetNode = path[0] as Node | undefined;
  if (!targetNode || !('nodeType' in targetNode)) return false;
  const activeLayers = Array.from(mountedLayers.keys()).filter(
    (entry) =>
      !entry.disabled &&
      entry.node &&
      entry.node.ownerDocument === targetNode.ownerDocument
  );

  for (const entry of activeLayers) {
    if (
      !entry.disableOutsidePointerEvents ||
      (entry.node && path.includes(entry.node))
    ) {
      continue;
    }

    const targetIsInHigherLayer = activeLayers.some(
      (other) =>
        other !== entry &&
        other.node &&
        path.includes(other.node) &&
        isAbove(other, entry)
    );
    if (!targetIsInHigherLayer) return true;
  }

  return false;
}

function isAbove(candidate: LayerEntry, other: LayerEntry): boolean {
  const candidateNode = candidate.node;
  const otherNode = other.node;

  if (candidateNode && otherNode && candidateNode !== otherNode) {
    if (otherNode.contains(candidateNode)) {
      return true;
    }

    if (candidateNode.contains(otherNode)) {
      return false;
    }
  }

  return (mountedLayers.get(candidate) ?? 0) > (mountedLayers.get(other) ?? 0);
}

function isTopLayer(entry: LayerEntry): boolean {
  if (entry.disabled || !mountedLayers.has(entry)) {
    return false;
  }

  for (const other of mountedLayers.keys()) {
    if (
      other !== entry &&
      !other.disabled &&
      other.node?.ownerDocument === entry.node?.ownerDocument &&
      isAbove(other, entry)
    ) {
      return false;
    }
  }

  return true;
}

function getLayerEntry(identity: object): LayerEntry {
  const existing = layerEntries.get(identity);

  if (existing) {
    return existing;
  }

  const created: LayerEntry = {
    node: null,
    unregister: null,
    isTop: null,
    setNode: (node: Element | null) => {
      if (!node) {
        const detached = created.node;
        queueMicrotask(() => {
          if (created.node === detached && !detached?.isConnected) {
            unregisterLayer(created);
          }
        });
        return;
      }

      if (created.node === node) {
        return;
      }

      const order = mountedLayers.get(created);
      unregisterLayer(created);

      created.node = node;
      mountedLayers.set(created, order ?? nextLayerOrder++);
      const ownerDocument = node.ownerDocument;
      const handleDocumentKeyDown = (event: KeyboardEvent) => {
        created.handleKeyDown(event);
      };
      const handleDocumentPointerDown = (event: PointerEvent) => {
        created.handlePointerDownCapture(event);
      };

      ownerDocument.addEventListener('keydown', handleDocumentKeyDown, true);
      ownerDocument.addEventListener(
        'pointerdown',
        handleDocumentPointerDown,
        true
      );
      created.unregister = () => {
        mountedLayers.delete(created);
      };
      created.unregisterDocumentListeners = () => {
        ownerDocument.removeEventListener(
          'keydown',
          handleDocumentKeyDown,
          true
        );
        ownerDocument.removeEventListener(
          'pointerdown',
          handleDocumentPointerDown,
          true
        );
      };
      created.isTop = () => isTopLayer(created);
    },
    handleKeyDown: (event: KeyboardEvent) => {
      if (created.disabled) {
        return;
      }

      // Escape that cancels an input composition belongs to the input method.
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        event.keyCode === 229
      ) {
        return;
      }

      if (created.lastEscapeEvent === event) {
        return;
      }
      created.lastEscapeEvent = event;
      runDismissCallbacks(created, 'escape');
    },
    handlePointerDownCapture: (event: PointerEvent) => {
      if (created.disabled) {
        return;
      }

      // Inside a shadow root `event.target` is only the host.
      const path = event.composedPath();
      const trigger = created.getTriggerNode?.();
      if (
        !created.node ||
        path.includes(created.node) ||
        (trigger && path.includes(trigger)) ||
        !created.isTop?.()
      ) {
        return;
      }

      const owner = created.node.ownerDocument;
      const blocked = shouldBlockPointerEvent(event);
      created.lastOutsidePointerEvent = event;
      runDismissCallbacks(created, 'outside');
      if (blocked) {
        guardOutsidePress(owner, event);
        event.preventDefault();
        event.stopPropagation();
      }
    },
    lastEscapeEvent: null,
    lastOutsidePointerEvent: null,
    unregisterDocumentListeners: null,
    disabled: false,
    disableOutsidePointerEvents: false,
    cleanupSignal: null,
  };

  layerEntries.set(identity, created);
  return created;
}

function registerLayerCleanup(identity: object, entry: LayerEntry) {
  const signal = getSignal();
  if (entry.cleanupSignal === signal) {
    return;
  }
  entry.cleanupSignal = signal;
  signal.addEventListener(
    'abort',
    () => {
      if (entry.cleanupSignal !== signal) {
        return;
      }
      unregisterLayer(entry);
      layerEntries.delete(identity);
    },
    { once: true }
  );
}

/**
 * Renders a part of `dismissable-layer`.
 */
export function dismissableLayerEntryCountForTests(): number {
  return layerEntries.size;
}

function unregisterLayer(entry: LayerEntry) {
  if (!entry.unregister) {
    return;
  }

  entry.unregister();
  entry.unregisterDocumentListeners?.();
  entry.unregister = null;
  entry.unregisterDocumentListeners = null;
  entry.isTop = null;
  entry.node = null;
}

function runDismissCallbacks(entry: LayerEntry, trigger: 'escape' | 'outside') {
  if (entry.disabled || !entry.isTop?.()) {
    return;
  }

  if (trigger === 'escape') {
    const escapeEvent =
      entry.lastEscapeEvent ??
      new KeyboardEvent('keydown', { cancelable: true, key: 'Escape' });

    entry.onEscapeKeyDown?.(escapeEvent);

    if (escapeEvent.defaultPrevented) {
      return;
    }

    escapeEvent.preventDefault?.();
    entry.onDismiss?.();
    return;
  }

  const pointerEvent =
    entry.lastOutsidePointerEvent ??
    new PointerEvent('pointerdown', { bubbles: true, cancelable: true });

  entry.onPointerDownOutside?.(pointerEvent);

  if (pointerEvent.defaultPrevented) {
    return;
  }

  entry.onInteractOutside?.(pointerEvent);

  if (pointerEvent.defaultPrevented) {
    return;
  }

  entry.onDismiss?.();
}

/**
 * Renders a part of `dismissable-layer`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function DismissableLayer(props: DismissableLayerProps): JSX.Element;
export function DismissableLayer(
  props: DismissableLayerAsChildProps
): JSX.Element;
export function DismissableLayer(
  props: DismissableLayerProps | DismissableLayerAsChildProps
) {
  return renderLayer(props);
}

/** The trigger owns its press even when it sits outside portaled content. */
export function DialogLayer(
  props: DismissableLayerProps & {
    getTriggerNode: () => HTMLElement | null;
  }
) {
  const { getTriggerNode, ...rest } = props;
  return renderLayer(rest, getTriggerNode);
}

function renderLayer(
  props: DismissableLayerProps | DismissableLayerAsChildProps,
  getTriggerNode?: () => HTMLElement | null
) {
  const {
    asChild,
    children,
    id,
    disabled = false,
    disableOutsidePointerEvents = false,
    onEscapeKeyDown,
    onPointerDownOutside,
    onInteractOutside,
    onDismiss,
    ref,
    ...rest
  } = props;

  const childRef = asChild
    ? (children as { props?: { ref?: Ref<Element> } } | null)?.props?.ref
    : undefined;
  const identity = state<object>({
    id: resolveCompoundId('dismissable-layer', id, children),
  })();
  const entry = getLayerEntry(identity);
  registerLayerCleanup(identity, entry);
  const setNode = (node: Element | null) => {
    if (node) {
      const becameEnabled = entry.disabled && !disabled;
      entry.disabled = disabled;
      if (becameEnabled && mountedLayers.has(entry))
        mountedLayers.set(entry, nextLayerOrder++);
      entry.disableOutsidePointerEvents = disableOutsidePointerEvents;
      entry.getTriggerNode = getTriggerNode;
      entry.onEscapeKeyDown = onEscapeKeyDown;
      entry.onPointerDownOutside = onPointerDownOutside;
      entry.onInteractOutside = onInteractOutside;
      entry.onDismiss = onDismiss;
    }
    entry.setNode(node);
  };

  const refHandler =
    asChild || ref
      ? composeRefs(ref as Ref<Element>, childRef, setNode)
      : setNode;

  const finalProps = mergeProps(rest, {
    ref: refHandler,
    'data-dismissable-layer': 'true',
  });

  if (asChild) {
    return <Slot asChild {...finalProps} children={children} />;
  }

  return <div {...finalProps}>{children}</div>;
}
