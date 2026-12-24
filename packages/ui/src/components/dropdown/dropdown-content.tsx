import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import { Presence, Slot } from '@askrjs/askr/foundations/structures';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { mergeComponentProps } from '../_internal/component-props';
import { registerRenderedPartId } from '../_internal/ssr-id-association';
import { trackCompositeOrder } from '../_internal/virtual-composite';
import { rovingFocus } from '../_internal/roving-focus';
import {
  focusBoundaryItem,
  handleBoundaryKeyDown,
} from '../_internal/boundary-focus';
import { DismissableLayer } from '../dismissable-layer';
import { FocusScope } from '../focus-scope';
import {
  claimOpenAutoFocus,
  dismissPopupWithTab,
  takeLastItemFocus,
} from '../_internal/focus';
import { getMenuCollection, getMenuCollectionItems } from '../_internal/menu';
import {
  clearOverlayPosition,
  getOverlayNodes,
  OVERLAY_Z_INDEX,
  registerOverlayNode,
  syncOverlayPosition,
} from '../_internal/overlay';
import { keepTriggerPress } from '../_internal/trigger-press';
import {
  createDropdownRenderContext,
  DropdownRenderContext,
  readDropdownChildRef,
  readDropdownRootContext,
  resolveDropdownState,
} from './dropdown.shared';
import type {
  DropdownContentAsChildProps,
  DropdownContentProps,
} from './dropdown.types';

/**
 * Renders a part of `dropdown`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function DropdownContent(
  props: DropdownContentProps
): JSX.Element | null;
export function DropdownContent(
  props: DropdownContentAsChildProps
): JSX.Element | null;
export function DropdownContent(
  props: DropdownContentProps | DropdownContentAsChildProps
) {
  const {
    asChild,
    children,
    forceMount = false,
    ref,
    side = 'bottom',
    align = 'start',
    sideOffset = 0,
    ...rest
  } = props;
  const root = readDropdownRootContext();
  if (root.open || forceMount) trackCompositeOrder(children);
  const renderContext = createDropdownRenderContext();
  const childRef = asChild ? readDropdownChildRef(children) : undefined;
  claimOpenAutoFocus(root.overlayIdentity, root.open, null);
  const { items, currentIndex, disabledIndexes } = root.resolvedState;
  const hasEnabledItems = items.some(
    (_item, index) => !disabledIndexes.includes(index)
  );
  const overlayNodes = getOverlayNodes(root.overlayIdentity);
  const collection = getMenuCollection(root.dropdownId);
  const overlayNodeOwner = {};
  const nav = rovingFocus({
    currentIndex,
    itemCount: Math.max(root.resolvedState.itemCount, 1),
    orientation: 'vertical',
    loop: true,
    isDisabled: (index) => disabledIndexes.includes(index),
    onNavigate: (index) => {
      if (!hasEnabledItems) {
        return;
      }

      root.setCurrentIndex(index);
      root.focusItem(index);
    },
  });
  const setNode = (node: HTMLElement | null) => {
    registerOverlayNode(
      root.overlayIdentity,
      'content',
      node,
      overlayNodeOwner
    );
    root.idAssociation.sync(node === null);

    if (node && root.open) {
      syncOverlayPosition(root.overlayIdentity, root.dropdownId, {
        side,
        align,
        sideOffset,
        zIndex: OVERLAY_Z_INDEX.dropdown,
      });
    } else {
      clearOverlayPosition(root.overlayIdentity);
    }

    if (claimOpenAutoFocus(root.overlayIdentity, root.open, node)) {
      queueMicrotask(() => {
        if (overlayNodes.content !== node || !node.isConnected) return;
        // Asked for by ArrowUp on the trigger. The focus scope may already
        // have focused the first item.
        if (takeLastItemFocus(root.overlayIdentity)) {
          focusBoundaryItem(-1, node, node, {
            itemCount: resolveDropdownState({
              dropdownId: root.dropdownId,
              currentIndexCandidate: 0,
            }).itemCount,
            collection,
            onNavigate: (index) => {
              root.setCurrentIndex(index);
              root.focusItem(index);
            },
          });
          return;
        }
        if (node.contains(node.ownerDocument.activeElement)) return;

        const liveItems = getMenuCollectionItems(collection);
        const target =
          liveItems.find(
            (item) => item.index === currentIndex && !item.disabled
          ) ?? liveItems.find((item) => !item.disabled);

        if (target) {
          root.focusItem(target.index);
        }
      });
    }
  };
  const refHandler =
    asChild || ref
      ? composeRefs(
          ref as Ref<HTMLElement>,
          childRef as Ref<HTMLElement>,
          setNode
        )
      : setNode;
  const motion = motionSurface(root.open, forceMount);
  const finalProps = mergeComponentProps(rest, {
    ref: refHandler,
    id: root.contentId,
    role: 'menu',
    'data-slot': 'dropdown-content',
    'data-state': root.open ? 'open' : 'closed',
    'data-side': side,
    'data-align': align,
    'data-side-offset': String(sideOffset),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      if (root.handleTypeaheadKeyDown(event)) {
        return;
      }

      handleBoundaryKeyDown(event, {
        itemCount: root.resolvedState.itemCount,
        collection,
        onNavigate: (index) => {
          root.setCurrentIndex(index);
          root.focusItem(index);
        },
      });
      nav.container.onKeyDown?.(event);

      if (event.defaultPrevented) {
        return;
      }

      dismissPopupWithTab(
        event,
        overlayNodes.trigger,
        overlayNodes.content ? [overlayNodes.content] : [],
        () => {
          root.setOpen(false);
        }
      );
    },
  });
  motion.bind(finalProps);
  registerRenderedPartId(
    finalProps,
    root.idAssociation.ssrContentId,
    motion.mounted
  );
  const nativeId = (finalProps as Record<string, unknown>).id;
  if (typeof nativeId === 'function') {
    (finalProps as Record<string, unknown>).id = () => {
      const id = nativeId();
      queueMicrotask(() => root.idAssociation.sync());
      return id;
    };
  }
  const contentNode = asChild ? (
    <Slot asChild {...finalProps} children={children} />
  ) : (
    <div {...finalProps}>{children}</div>
  );

  return (
    <Presence present={motion.mounted}>
      <FocusScope
        inert={!root.open}
        autoFocus={root.open}
        restoreFocus
        restoreFocusTarget={() => overlayNodes.trigger}
      >
        <DismissableLayer
          onPointerDownOutside={(event) =>
            keepTriggerPress(root.overlayIdentity, event)
          }
          disabled={!root.open}
          onDismiss={() => {
            root.setOpen(false);
          }}
        >
          <DropdownRenderContext value={renderContext}>
            {contentNode}
          </DropdownRenderContext>
        </DismissableLayer>
      </FocusScope>
    </Presence>
  );
}
