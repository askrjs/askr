import { controllableState } from '@askrjs/askr/foundations/state';
import { cspNonce, getSignal, state } from '@askrjs/askr';
import { task, watch } from '@askrjs/askr/resources';
import { resolveCompoundId, resolvePartId } from '../_internal/id';
import {
  captureOverlayNonce,
  clearOverlayPosition,
  createOverlayIdentity,
  getOverlayNodes,
  getPersistentPortal,
  registerOverlayNode,
  syncOverlayStackActive,
  syncOverlayPosition,
} from '../_internal/overlay';
import {
  resolveTooltipPositionOptions,
  TooltipRootContext,
  type TooltipPositionOptions,
  type TooltipRootContextValue,
} from './tooltip.shared';
import type { TooltipProps } from './tooltip.types';
import { OverlayPortalHost } from '../_internal/overlay-portal-host';
import { syncIdAssociation } from '../_internal/id-association';
import {
  createSsrIdRegistration,
  ssrAttributeRootProps,
  type SsrIdRegistration,
} from '../_internal/ssr-id-association';

type OpenTooltip = {
  open: boolean;
  dismiss: () => void;
  /** Whether its content holds the node. */
  holds: (node: Node) => boolean;
};

// Focus and the pointer can each ask for one, and only one is shown.
const openTooltips = new Set<OpenTooltip>();

function scheduleTooltipPortalSync(callback: () => void) {
  queueMicrotask(callback);
}

/**
 * Renders a part of `tooltip`.
 */
export function Tooltip(props: TooltipProps) {
  const { children, id, open, defaultOpen = false, onOpenChange } = props;
  const openState = controllableState({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });
  const tooltipId = resolveCompoundId('tooltip', id, children);
  const overlayIdentity = state(createOverlayIdentity())();
  const cleanupSignal = getSignal();
  syncOverlayStackActive(overlayIdentity, openState(), cleanupSignal);
  const focusEntry = state({
    adoptTrigger: false,
    focusRequestSent: false,
    generation: 0,
    releaseFrame: null as number | null,
    frameWindow: null as Window | null,
    listenerDocument: null as Document | null,
    focusListener: null as ((event: FocusEvent) => void) | null,
  })();
  captureOverlayNonce(overlayIdentity, cspNonce());
  const contentId = resolvePartId(tooltipId, 'content');
  const ssrContent = state(createSsrIdRegistration(contentId))();
  const portal = getPersistentPortal(overlayIdentity);
  const overlayNodes = getOverlayNodes(overlayIdentity);
  const association = state({ automatic: true })();
  const syncDescription = () => {
    if (openState()) {
      syncIdAssociation(
        overlayNodes.trigger,
        overlayNodes.content,
        'aria-describedby',
        association.automatic
      );
    } else if (association.automatic) {
      overlayNodes.trigger?.removeAttribute('aria-describedby');
    }
  };
  const triggerNodeOwner = {};
  const contentNodeOwner = {};
  let contentPosition: TooltipPositionOptions = resolveTooltipPositionOptions();
  const releaseTriggerAdoption = () => {
    const generation = focusEntry.generation + 1;
    focusEntry.generation = generation;
    if (focusEntry.releaseFrame !== null) {
      focusEntry.frameWindow?.cancelAnimationFrame(focusEntry.releaseFrame);
    }
    queueMicrotask(() => {
      if (cleanupSignal.aborted) {
        focusEntry.adoptTrigger = false;
        return;
      }
      if (focusEntry.generation !== generation) return;
      const ownerWindow = overlayNodes.trigger?.ownerDocument.defaultView;
      if (!ownerWindow) {
        focusEntry.adoptTrigger = false;
        return;
      }
      focusEntry.frameWindow = ownerWindow;
      focusEntry.releaseFrame = ownerWindow.requestAnimationFrame(() => {
        focusEntry.releaseFrame = null;
        if (focusEntry.generation === generation) {
          focusEntry.adoptTrigger = false;
        }
      });
    });
  };

  const onFocusIn = (event: FocusEvent) => {
    if (!focusEntry.focusRequestSent) return;
    const trigger = overlayNodes.trigger;
    if (
      trigger &&
      event.target &&
      'nodeType' in event.target &&
      trigger.contains(event.target as Node)
    ) {
      return;
    }
    releaseFocusAdoption();
  };

  const releaseFocusAdoption = () => {
    focusEntry.generation += 1;
    if (focusEntry.releaseFrame !== null) {
      focusEntry.frameWindow?.cancelAnimationFrame(focusEntry.releaseFrame);
      focusEntry.releaseFrame = null;
    }
    if (focusEntry.listenerDocument && focusEntry.focusListener) {
      focusEntry.listenerDocument.removeEventListener(
        'focusin',
        focusEntry.focusListener,
        true
      );
      focusEntry.listenerDocument = null;
      focusEntry.focusListener = null;
    }
    focusEntry.focusRequestSent = false;
    focusEntry.adoptTrigger = false;
  };

  const closeTimer = state<{
    id: ReturnType<typeof setTimeout> | undefined;
  }>({ id: undefined })();
  const cancelClose = () => {
    clearTimeout(closeTimer.id);
    closeTimer.id = undefined;
  };

  task(() => () => {
    cancelClose();
    releaseFocusAdoption();
  });

  // One object for the life of the tooltip, holding the latest render's values.
  const self = state<OpenTooltip>({
    open: false,
    dismiss: () => {},
    holds: () => false,
  })();
  self.open = openState();
  self.holds = (node) => overlayNodes.content?.contains(node) === true;
  // On `open` turning true, however late an owner answers and also from code.
  // An owner that refuses to close changes nothing, so this cannot loop.
  watch(
    () => self.open,
    (isOpen) => {
      if (!isOpen) {
        openTooltips.delete(self);
        return;
      }
      openTooltips.add(self);
      queueMicrotask(dismissOthers);
    }
  );
  task(() => () => {
    openTooltips.delete(self);
  });

  const dismissOthers = () => {
    if (!self.open || !openTooltips.has(self)) return;
    // Only those that opened earlier, so that two opening together do not
    // close each other.
    for (const other of openTooltips) {
      if (other === self) return;
      const trigger = overlayNodes.trigger;
      if (!(trigger && other.holds(trigger))) {
        other.dismiss();
      }
    }
  };

  const updateOpen = (nextOpen: boolean) => {
    cancelClose();
    if (!nextOpen && focusEntry.adoptTrigger) {
      return;
    }
    if (openState() === nextOpen) {
      return;
    }
    openState.set(nextOpen);

    // The committed content ref owns position cleanup, including retained exits.
    if (!nextOpen) return;

    scheduleTooltipPortalSync(() => {
      if (overlayNodes.content) {
        syncOverlayPosition(overlayIdentity, tooltipId, contentPosition);
      }
    });
  };

  self.dismiss = () => {
    // Another tooltip takes over, even while focus is still arriving here.
    focusEntry.adoptTrigger = false;
    updateOpen(false);
  };

  // Long enough for the pointer to cross the gap onto the content.
  const scheduleClose = () => {
    cancelClose();
    closeTimer.id = setTimeout(() => {
      closeTimer.id = undefined;
      const trigger = overlayNodes.trigger;
      if (
        trigger?.matches(':focus-visible') ||
        trigger?.querySelector(':focus-visible')
      ) {
        return;
      }
      updateOpen(false);
    }, 100);
  };

  const withCommittedIdSync = (
    registration: SsrIdRegistration
  ): SsrIdRegistration => ({
    cell: registration.cell,
    register(renderedId, signal) {
      registration.register(renderedId, signal);
      scheduleTooltipPortalSync(() => {
        if (
          !signal.aborted &&
          overlayNodes.trigger?.isConnected &&
          overlayNodes.content?.isConnected
        ) {
          syncDescription();
        }
      });
    },
  });

  const rootContext: TooltipRootContextValue = {
    tooltipId,
    get open() {
      return openState();
    },
    setOpen: updateOpen,
    openFromFocus: () => {
      // A controlled owner may decline the open request, leaving openState
      // false. Keep the request latched through the focus cycle so delayed
      // trigger ref attachment cannot emit a duplicate open request.
      if (focusEntry.focusRequestSent) return;
      focusEntry.focusRequestSent = true;
      const ownerDocument = overlayNodes.trigger?.ownerDocument;
      if (ownerDocument) {
        focusEntry.listenerDocument = ownerDocument;
        focusEntry.focusListener = onFocusIn;
        ownerDocument.addEventListener('focusin', onFocusIn, true);
      }
      focusEntry.adoptTrigger = true;
      updateOpen(true);
      releaseTriggerAdoption();
    },
    releaseFocusAdoption,
    scheduleClose,
    cancelClose,
    getContentNode: () => overlayNodes.content,
    getTriggerNode: () => overlayNodes.trigger,
    contentId,
    ssrContent: withCommittedIdSync(ssrContent),
    portal,
    registerContentPosition: (nextPosition: TooltipPositionOptions) => {
      contentPosition = nextPosition;
    },
    setTriggerNode: (
      node: HTMLElement | null,
      automaticDescription: boolean
    ) => {
      registerOverlayNode(overlayIdentity, 'trigger', node, triggerNodeOwner);
      if (node && overlayNodes.trigger === node)
        association.automatic = automaticDescription;
      syncDescription();
      if (
        node &&
        focusEntry.focusRequestSent &&
        node.ownerDocument.activeElement !== node
      ) {
        node.focus();
      }
    },
    setContentNode: (node: HTMLElement | null) => {
      registerOverlayNode(overlayIdentity, 'content', node, contentNodeOwner);
      syncDescription();
    },
    syncPosition: () => {
      if (overlayNodes.content) {
        syncOverlayPosition(overlayIdentity, tooltipId, contentPosition);
      }
    },
    clearPosition: () => {
      clearOverlayPosition(overlayIdentity);
    },
  };
  return (
    <TooltipRootContext value={rootContext} {...ssrAttributeRootProps}>
      <>
        {children}
        <OverlayPortalHost portal={portal} />
      </>
    </TooltipRootContext>
  );
}
