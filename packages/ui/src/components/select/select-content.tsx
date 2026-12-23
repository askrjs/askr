import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import { For } from '@askrjs/askr/control';
import {
  Presence,
  Slot,
  type JSXElement,
} from '@askrjs/askr/foundations/structures';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { mergeComponentProps } from '../_internal/component-props';
import { collectJsxElements } from '../_internal/jsx';
import { registerRenderedPartId } from '../_internal/ssr-id-association';
import { trackCompositeOrder } from '../_internal/virtual-composite';
import { rovingFocus } from '../_internal/roving-focus';
import { handleBoundaryKeyDown } from '../_internal/boundary-focus';
import { DismissableLayer } from '../dismissable-layer';
import { FocusScope } from '../focus-scope';
import { SelectItem } from './select-item';
import { claimOpenAutoFocus, dismissPopupWithTab } from '../_internal/focus';
import { getMenuCollection, getMenuCollectionItems } from '../_internal/menu';
import {
  clearOverlayPosition,
  getOverlayNodes,
  OVERLAY_Z_INDEX,
  registerOverlayNode,
  syncOverlayPosition,
} from '../_internal/overlay';
import {
  createSelectRenderContext,
  readSelectRootContext,
  SelectRenderContext,
  SelectRootContext,
  resolveSelectSlotRef,
} from './select.shared';
import type {
  SelectContentAsChildProps,
  SelectContentProps,
} from './select.types';

// Preserve For's keyed row lifecycle while collecting only option metadata.
// Even hidden form controls in a row or fallback would submit their values.
function closedOptions(children: unknown): JSXElement[] {
  return collectJsxElements(
    children,
    (element) => element.type === For || element.type === SelectItem
  ).map((element) => {
    const { children: render, fallback } = element.props;
    if (element.type !== For || typeof render !== 'function') return element;
    return {
      ...element,
      props: {
        ...element.props,
        fallback: fallback == null ? fallback : closedOptions(fallback),
        children: (item: unknown, index: () => number) =>
          closedOptions(render(item, index)),
      },
    };
  });
}

/**
 * Renders a part of `select` with `role="listbox"`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function SelectContent(props: SelectContentProps): JSX.Element | null;
export function SelectContent(
  props: SelectContentAsChildProps
): JSX.Element | null;
export function SelectContent(
  props: SelectContentProps | SelectContentAsChildProps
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

  const root = readSelectRootContext();
  claimOpenAutoFocus(root.overlayIdentity, root.open, null);
  trackCompositeOrder(children);
  const renderContext = createSelectRenderContext();
  const { currentIndex, disabledIndexes } = root.resolvedState;
  const overlayNodes = getOverlayNodes(root.overlayIdentity);
  const collection = getMenuCollection(root.selectId);
  const overlayNodeOwner = {};
  const nav = rovingFocus({
    currentIndex,
    itemCount: Math.max(root.resolvedState.itemCount, 1),
    orientation: 'vertical',
    loop: true,
    isDisabled: (index) => disabledIndexes.includes(index),
    onNavigate: (index) => {
      root.setCurrentIndex(index);
      root.focusItem(index);
    },
  });
  const motion = motionSurface(root.open, forceMount);
  const finalProps = mergeComponentProps(rest, {
    ref: composeRefs(
      resolveSelectSlotRef(
        asChild,
        children,
        ref as Ref<Element> | undefined
      ) as Ref<HTMLElement> | undefined,
      (node: HTMLElement | null) => {
        registerOverlayNode(
          root.overlayIdentity,
          'content',
          node,
          overlayNodeOwner
        );
        root.idAssociation.sync(node === null);
        if (node && root.open) {
          syncOverlayPosition(root.overlayIdentity, root.selectId, {
            side,
            align,
            sideOffset,
            matchTriggerWidth: true,
            zIndex: OVERLAY_Z_INDEX.dropdown,
          });
        } else {
          clearOverlayPosition(root.overlayIdentity);
        }

        if (claimOpenAutoFocus(root.overlayIdentity, root.open, node)) {
          queueMicrotask(() => {
            if (
              overlayNodes.content !== node ||
              !node.isConnected ||
              node.contains(node.ownerDocument.activeElement)
            ) {
              return;
            }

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
      }
    ),
    id: root.contentId,
    role: 'listbox',
    'data-slot': 'select-content',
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
  // The static declaration scan cannot see options produced by a For row.
  if (!motion.mounted) {
    const options = closedOptions(children);
    if (options.some((element) => element.type === For)) {
      registerRenderedPartId(
        finalProps,
        root.idAssociation.ssrContentId,
        false
      );
      return (
        <SelectRenderContext value={{ ...renderContext, collectOnly: true }}>
          <div hidden inert>
            {options}
          </div>
        </SelectRenderContext>
      );
    }
  }
  // Only rendered content is a target for the trigger's `aria-controls`.
  registerRenderedPartId(
    finalProps,
    root.idAssociation.ssrContentId,
    motion.mounted
  );
  const nativeId = (finalProps as Record<string, unknown>).id;
  if (motion.mounted && typeof nativeId === 'function') {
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
  const scopedContentNode = (
    <SelectRootContext value={root}>
      <SelectRenderContext value={renderContext}>
        {contentNode}
      </SelectRenderContext>
    </SelectRootContext>
  );

  return (
    <Presence present={motion.mounted}>
      {/* Let the listbox focus its current option. Generic autofocus would
          focus the first descendant before the option refs have committed. */}
      <FocusScope
        inert={!root.open}
        autoFocus={root.open && currentIndex < 0}
        restoreFocus
      >
        <DismissableLayer
          onPointerDownOutside={(event) => {
            const trigger = getOverlayNodes(root.overlayIdentity).trigger;
            if (
              trigger &&
              event.target &&
              'nodeType' in event.target &&
              trigger.contains(event.target as Node)
            )
              event.preventDefault();
          }}
          disabled={!root.open}
          onDismiss={() => {
            const trigger = overlayNodes.trigger;
            root.setOpen(false);
            queueMicrotask(() => {
              if (trigger?.isConnected && !trigger.hasAttribute('disabled')) {
                trigger.focus();
              }
            });
          }}
        >
          {scopedContentNode}
        </DismissableLayer>
      </FocusScope>
    </Presence>
  );
}
