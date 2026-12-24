import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import { getSignal, state } from '@askrjs/askr';
import { Presence, Slot } from '@askrjs/askr/foundations/structures';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { mergeComponentProps } from '../_internal/component-props';
import {
  registerRenderedPartId,
  setSsrIdAssociation,
} from '../_internal/ssr-id-association';
import { findEnabledIndex, rovingFocus } from '../_internal/roving-focus';
import { handleBoundaryKeyDown } from '../_internal/boundary-focus';
import { DismissableLayer } from '../dismissable-layer';
import { FocusScope } from '../focus-scope';
import {
  claimOpenAutoFocus,
  dismissPopupWithTab,
  focusCollectionItemWithRestore,
  restorePendingCollectionItemFocus,
  type PendingCollectionFocus,
} from '../_internal/focus';
import {
  trackCompositeOrder,
  VirtualCompositeOwnerContext,
} from '../_internal/virtual-composite';
import { pathIsOpen } from '../_internal/hierarchical-menu';
import { keepTriggerPress } from '../_internal/trigger-press';
import {
  getCompositeCollection,
  observeCompositeCollection,
} from '../_internal/composite';
import {
  handleTypeaheadKeyDown,
  handleTypeaheadKeyUp,
  registerTypeaheadCleanup,
} from '../_internal/typeahead';
import {
  clearOverlayPosition,
  getOverlayNodes,
  OVERLAY_Z_INDEX,
  primeOverlayPosition,
  registerOverlayNode,
  syncOverlayStackActive,
  syncOverlayPosition,
} from '../_internal/overlay';
import {
  createMenubarContentRenderContext,
  MenubarContentContext,
  MenubarContentRenderContext,
  readOptionalMenubarRootContext,
  readMenubarSubContext,
  resolveMenubarContentOwner,
  resolveMenubarContentState,
  readMenubarChildRef,
  type MenubarContentContextValue,
  type MenubarIdAssociation,
} from './menubar.shared';
import type {
  MenubarContentAsChildProps,
  MenubarContentProps,
  MenubarSubContentAsChildProps,
  MenubarSubContentProps,
} from './menubar.types';
import { resolveTextDirection } from '../_internal/direction';

function renderMenubarSurfaceContent(
  props:
    | MenubarContentProps
    | MenubarContentAsChildProps
    | MenubarSubContentProps
    | MenubarSubContentAsChildProps,
  owner: {
    contentId: string;
    triggerId: string;
    overlayId: string;
    overlayIdentity: object;
    idAssociation: MenubarIdAssociation;
    path: string[];
  }
) {
  const {
    asChild,
    children,
    forceMount = false,
    ref,
    side: requestedSide,
    align = 'start',
    sideOffset = 0,
    ...rest
  } = props;
  // A submenu opens beside its parent menu; `path` is one menu deeper.
  const submenu = owner.path.length > 1;
  const side = requestedSide ?? (submenu ? 'right' : 'bottom');
  const cleanupSignal = getSignal();
  const currentIndexState = state(0);
  const typeaheadIdentity = state<object>({})();
  const pendingFocus = state<PendingCollectionFocus>({ index: null })();
  registerTypeaheadCleanup(typeaheadIdentity, cleanupSignal);
  const setCurrentIndex = (index: number) => {
    if (currentIndexState() !== index) {
      currentIndexState.set(index);
    }
  };
  const collection = observeCompositeCollection(owner.contentId);
  const focusItem = (index: number) => {
    focusCollectionItemWithRestore(pendingFocus, collection, index);
  };
  function handleContentTypeaheadKeyDown(event: KeyboardEvent) {
    return handleTypeaheadKeyDown(typeaheadIdentity, event, () => {
      const liveState = resolveMenubarContentState(contentContext);
      const currentItemIndex = liveState.items.findIndex(
        (item) => item.index === liveState.currentIndex
      );

      return {
        currentIndex: currentItemIndex,
        items: liveState.items,
        onMatch: (matchIndex) => {
          const index = liveState.items[matchIndex]?.index;
          if (index === undefined) return;
          contentContext.setCurrentIndex(index);
          contentContext.focusItem(index);
        },
      };
    });
  }
  const contentContext: MenubarContentContextValue = {
    contentId: owner.contentId,
    triggerId: owner.triggerId,
    overlayId: owner.overlayId,
    overlayIdentity: owner.overlayIdentity,
    path: owner.path,
    currentIndexCandidate: currentIndexState(),
    setCurrentIndex,
    focusItem,
    restoreItemFocus: (index, node) => {
      restorePendingCollectionItemFocus(pendingFocus, index, node);
    },
    handleTypeaheadKeyDown: handleContentTypeaheadKeyDown,
    handleTypeaheadKeyUp: (event) =>
      handleTypeaheadKeyUp(typeaheadIdentity, event),
  };
  const runtimeRenderContext = createMenubarContentRenderContext();

  const root = readOptionalMenubarRootContext();

  if (!root) {
    return null;
  }

  const { currentIndex, disabledItemIndexes, itemCount } =
    resolveMenubarContentState(contentContext);
  const open = pathIsOpen(root.openPath, contentContext.path);
  if (open || forceMount) trackCompositeOrder(children);
  claimOpenAutoFocus(contentContext.overlayIdentity, open, null);
  syncOverlayStackActive(contentContext.overlayIdentity, open, cleanupSignal);
  const overlayNodes = getOverlayNodes(contentContext.overlayIdentity);
  const overlayNodeOwner = {};

  if (open) {
    primeOverlayPosition(
      contentContext.overlayIdentity,
      contentContext.overlayId,
      OVERLAY_Z_INDEX.dropdown
    );
  }

  const nav = rovingFocus({
    currentIndex,
    itemCount: Math.max(itemCount, 1),
    orientation: 'vertical',
    loop: true,
    isDisabled: (index) => disabledItemIndexes.includes(index),
    onNavigate: (index) => {
      contentContext.setCurrentIndex(index);
      contentContext.focusItem(index);
    },
  });
  const openAdjacentMenu = (direction: 1 | -1) => {
    const { items, itemCount, disabledTriggerIndexes } = root.resolvedState;
    const current = items.find(
      (item) => item.menuKey === contentContext.path[0]
    )?.index;
    if (current === undefined) return;
    const next = findEnabledIndex(
      current,
      direction,
      itemCount,
      root.loop,
      (index) => disabledTriggerIndexes.includes(index)
    );
    if (next !== undefined) root.focusTrigger(next);
  };
  const setNode = (node: HTMLElement | null) => {
    const ownerDocument =
      node?.ownerDocument ??
      overlayNodes.content?.ownerDocument ??
      overlayNodes.trigger?.ownerDocument ??
      document;
    if (node)
      owner.idAssociation.automatic.labelledBy =
        (rest as Record<string, unknown>)['aria-labelledby'] === undefined;
    registerOverlayNode(
      contentContext.overlayIdentity,
      'content',
      node,
      overlayNodeOwner
    );
    owner.idAssociation.sync(node === null);
    if (!node) {
      registerOverlayNode(
        contentContext.overlayIdentity,
        'trigger',
        null,
        overlayNodeOwner
      );
    }
    const ensureTriggerRegistered = () => {
      if (overlayNodes.trigger) {
        return overlayNodes.trigger;
      }

      const fallbackTrigger = ownerDocument.getElementById(
        contentContext.triggerId
      );

      if (fallbackTrigger) {
        registerOverlayNode(
          contentContext.overlayIdentity,
          'trigger',
          fallbackTrigger as HTMLElement,
          overlayNodeOwner
        );
      }

      return overlayNodes.trigger;
    };

    const isOpen = () => pathIsOpen(root.getOpenPath(), contentContext.path);

    const syncPosition = (attempt = 0) => {
      if (!node || overlayNodes.content !== node || !node.isConnected) {
        clearOverlayPosition(contentContext.overlayIdentity);
        return;
      }

      if (!isOpen()) {
        clearOverlayPosition(contentContext.overlayIdentity);
        return;
      }

      const trigger = ensureTriggerRegistered();
      const mirrored =
        requestedSide === undefined &&
        submenu &&
        trigger &&
        getComputedStyle(trigger).direction === 'rtl';

      syncOverlayPosition(
        contentContext.overlayIdentity,
        contentContext.overlayId,
        {
          side: mirrored ? 'left' : side,
          align,
          sideOffset,
          zIndex: OVERLAY_Z_INDEX.dropdown,
        }
      );

      if (getComputedStyle(node).position === 'fixed') {
        return;
      }

      if (attempt >= 8) return;

      requestAnimationFrame(() => {
        syncPosition(attempt + 1);
      });
    };

    if (node && isOpen()) {
      queueMicrotask(() => {
        syncPosition(0);
      });
    } else {
      clearOverlayPosition(contentContext.overlayIdentity);
    }

    if (claimOpenAutoFocus(contentContext.overlayIdentity, open, node)) {
      queueMicrotask(() => {
        queueMicrotask(() => {
          if (
            overlayNodes.content !== node ||
            !node.isConnected ||
            node.contains(node.ownerDocument.activeElement)
          ) {
            return;
          }

          const liveItems = collection.items();
          const target =
            liveItems.find(
              (item) =>
                item.metadata.index === currentIndex && !item.metadata.disabled
            ) ?? liveItems.find((item) => !item.metadata.disabled);

          target?.node.focus();
        });
      });
    }
  };
  const refHandler = composeRefs(
    ref as Ref<HTMLElement> | undefined,
    (asChild ? readMenubarChildRef(children) : undefined) as
      | Ref<HTMLElement>
      | undefined,
    setNode
  );
  const motion = motionSurface(open, forceMount);
  const finalProps = mergeComponentProps(rest, {
    ref: refHandler,
    id: contentContext.contentId,
    role: 'menu',
    'aria-labelledby': contentContext.triggerId,
    'data-slot': 'menubar-content',
    'data-state': open ? 'open' : 'closed',
    'data-side': side,
    'data-align': align,
    'data-side-offset': String(sideOffset),
    'data-askr-overlay-id':
      open || motion.exiting ? contentContext.overlayId : undefined,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      if (contentContext.handleTypeaheadKeyDown(event)) {
        return;
      }

      handleBoundaryKeyDown(event, {
        itemCount,
        collection: getCompositeCollection(contentContext.contentId),
        onNavigate: (index) => {
          contentContext.setCurrentIndex(index);
          contentContext.focusItem(index);
        },
      });
      nav.container.onKeyDown?.(event);

      if (event.defaultPrevented) {
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        root.setOpenPath(contentContext.path.slice(0, -1));
      }

      const rtl = resolveTextDirection(event) === 'rtl';
      const closeKey = rtl ? 'ArrowRight' : 'ArrowLeft';
      const nextKey = rtl ? 'ArrowLeft' : 'ArrowRight';
      if (event.key === closeKey && contentContext.path.length > 1) {
        event.preventDefault();
        root.setOpenPath(contentContext.path.slice(0, -1));
      } else if (
        (event.key === closeKey || event.key === nextKey) &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        // A text field in the menu keeps its arrows.
        (event.target as Element).closest('[role^="menu"]') === event.target
      ) {
        event.preventDefault();
        openAdjacentMenu(event.key === nextKey ? 1 : -1);
      }

      if (event.key === 'Tab') {
        const rootTrigger = getCompositeCollection(root.menubarId)
          .items()
          .find((item) => item.metadata.value === contentContext.path[0])?.node;

        dismissPopupWithTab(
          event,
          rootTrigger ?? null,
          Array.from(
            (
              event.currentTarget as HTMLElement
            ).ownerDocument.querySelectorAll<HTMLElement>(
              '[data-slot="menubar-content"]'
            )
          ),
          () => {
            root.setOpenPath([]);
          }
        );
      }
    },
  });
  motion.bind(finalProps);
  registerRenderedPartId(
    finalProps,
    owner.idAssociation.ssrContentId,
    motion.mounted
  );
  setSsrIdAssociation(
    finalProps,
    'aria-labelledby',
    owner.idAssociation.ssrTriggerId,
    (rest as Record<string, unknown>)['aria-labelledby'] === undefined
  );
  const nativeId = (finalProps as Record<string, unknown>).id;
  if (typeof nativeId === 'function') {
    (finalProps as Record<string, unknown>).id = () => {
      const id = nativeId();
      queueMicrotask(() => owner.idAssociation.sync());
      return id;
    };
  }
  return (
    <Presence present={motion.mounted}>
      <MenubarContentContext value={contentContext}>
        <MenubarContentRenderContext value={runtimeRenderContext}>
          <VirtualCompositeOwnerContext value>
            <FocusScope inert={!open} autoFocus={false} restoreFocus>
              <DismissableLayer
                onPointerDownOutside={(event) =>
                  keepTriggerPress(contentContext.overlayIdentity, event)
                }
                disabled={!open}
                onDismiss={() => {
                  root.setOpenPath(contentContext.path.slice(0, -1));
                }}
              >
                {asChild ? (
                  <Slot
                    asChild
                    {...finalProps}
                    children={children as JSX.Element}
                  />
                ) : (
                  <div {...finalProps}>{children}</div>
                )}
              </DismissableLayer>
            </FocusScope>
          </VirtualCompositeOwnerContext>
        </MenubarContentRenderContext>
      </MenubarContentContext>
    </Presence>
  );
}

/**
 * Renders a part of `menubar`.
 */
export function MenubarContent(props: MenubarContentProps): JSX.Element | null;
export function MenubarContent(
  props: MenubarContentAsChildProps
): JSX.Element | null;
export function MenubarContent(
  props: MenubarContentProps | MenubarContentAsChildProps
) {
  return renderMenubarSurfaceContent(props, resolveMenubarContentOwner());
}

/**
 * Renders a part of `menubar`.
 */
export function MenubarSubContent(
  props: MenubarSubContentProps
): JSX.Element | null;
export function MenubarSubContent(
  props: MenubarSubContentAsChildProps
): JSX.Element | null;
export function MenubarSubContent(
  props: MenubarSubContentProps | MenubarSubContentAsChildProps
) {
  const sub = readMenubarSubContext();
  return renderMenubarSurfaceContent(props, {
    contentId: sub.contentId,
    triggerId: sub.triggerId,
    overlayId: sub.triggerId,
    overlayIdentity: sub.overlayIdentity,
    idAssociation: sub.idAssociation,
    path: sub.path,
  });
}
