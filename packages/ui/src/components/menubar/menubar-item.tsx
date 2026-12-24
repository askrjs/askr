import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  nativeButtonProps,
  resolveCompositeDisabled,
  withDefaultNativeButtonType,
} from '../_internal/native-control';
import { Slot } from '@askrjs/askr/foundations/structures';
import { state } from '@askrjs/askr';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { mergeComponentProps } from '../_internal/component-props';
import {
  registerSsrPartId,
  setSsrIdAssociation,
  ssrAttributeRootProps,
} from '../_internal/ssr-id-association';
import { pressable } from '@askrjs/askr/foundations/interactions';
import { rovingFocus } from '../_internal/roving-focus';
import {
  compositeItemFocusProps,
  repairFocusForDisabledItem,
  repairFocusForRemovedItem,
} from '../_internal/focus';
import { createCompositeOrderHandle } from '../_internal/composite-order';
import { resolvePartId } from '../_internal/id';
import { createPointerOpenClaim } from '../_internal/trigger-press';
import { pathIsOpen } from '../_internal/hierarchical-menu';
import { resolveMenuItemText } from '../_internal/menu';
import { getOverlayNodes, registerOverlayNode } from '../_internal/overlay';
import { runCancelablePress } from '../_internal/press';
import {
  getCompositeCollection,
  registerCompositeNode,
} from '../_internal/composite';
import {
  MenubarSubContext,
  readMenubarContentContext,
  readMenubarContentRenderContext,
  createMenubarIdAssociation,
  readOptionalMenubarRootContext,
  readMenubarSubContext,
  resolveMenubarContentState,
  omitMenubarStateAriaProps,
  readMenubarChildRef,
  type MenubarSubContextValue,
} from './menubar.shared';
import type {
  MenubarItemAsChildProps,
  MenubarItemProps,
  MenubarSubProps,
  MenubarSubTriggerAsChildProps,
  MenubarSubTriggerProps,
} from './menubar.types';
import { resolveTextDirection } from '../_internal/direction';
import {
  claimVirtualCompositePlacement,
  resolveVirtualCompositePlacement,
} from '../_internal/virtual-composite';

const pendingHovers = new WeakMap<EventTarget, ReturnType<typeof setTimeout>>();

function cancelHoverIntent(event: PointerEvent) {
  clearTimeout(pendingHovers.get(event.currentTarget!));
}

/**
 * Waits before an open submenu gives way to the item under the pointer, so that
 * crossing items on the way into the submenu leaves it open. Any other change to
 * what is open in the meantime drops the request.
 */
function followHoverIntent(
  event: PointerEvent,
  getOpenPath: () => string[],
  apply: () => void
) {
  cancelHoverIntent(event);
  // A tap has no travel to protect.
  if (event.pointerType === 'touch') {
    apply();
    return;
  }
  const node = event.currentTarget as HTMLElement;
  const openPath = getOpenPath();
  pendingHovers.set(
    node,
    setTimeout(() => {
      if (node.isConnected && getOpenPath() === openPath) apply();
    }, 200)
  );
}

function MenubarSubScopeView(props: { children?: unknown }) {
  return <>{props.children}</>;
}

/**
 * Renders a part of `menubar`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function MenubarItem(props: MenubarItemProps): JSX.Element | null;
export function MenubarItem(props: MenubarItemAsChildProps): JSX.Element | null;
export function MenubarItem(props: MenubarItemProps | MenubarItemAsChildProps) {
  const {
    asChild,
    children,
    disabled: disabledProp,
    onPress,
    ref,
    textValue,
    type: typeProp,
    ...rest
  } = props;
  const disabled = resolveCompositeDisabled(
    children,
    disabledProp,
    asChild === true
  );
  const callerProps = omitMenubarStateAriaProps(rest, ['aria-disabled']);
  const content = readMenubarContentContext();
  const renderContext = readMenubarContentRenderContext();
  const placement = state<{ index: number; setSize?: number }>({ index: -1 })();
  const scopedVirtualPlacement = claimVirtualCompositePlacement(
    placement,
    renderContext.claimSurfaceIndex,
    renderContext.virtualIdentity
  );
  const orderHandle = createCompositeOrderHandle(placement);
  const surfaceIndex = scopedVirtualPlacement?.index ?? placement.index;

  const root = readOptionalMenubarRootContext();

  if (!root) {
    return null;
  }

  const surfaceId = resolvePartId(content.contentId, `item-${surfaceIndex}`);
  const itemText = resolveMenuItemText(children, textValue);
  const { currentIndex, disabledItemIndexes, itemCount } =
    resolveMenubarContentState(content);
  const collection = getCompositeCollection(content.contentId);
  const nav = rovingFocus({
    currentIndex,
    itemCount: Math.max(itemCount, 1),
    orientation: 'vertical',
    loop: true,
    isDisabled: (index) => disabledItemIndexes.includes(index),
    onNavigate: (index) => {
      content.setCurrentIndex(index);
      content.focusItem(index);
    },
  });
  const interactionProps = pressable({
    disabled,
    onPress: (event) => {
      runCancelablePress(event, onPress, () => {
        root.setOpenPath([]);
      });
    },
    isNativeButton: false,
  });
  const itemFocusProps = nav.item(surfaceIndex);
  const focusRepairProps = compositeItemFocusProps();
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!disabled && content.handleTypeaheadKeyDown(event)) {
      return;
    }

    interactionProps.onKeyDown?.(event);
  };
  const handleKeyUp = (event: KeyboardEvent) => {
    if (content.handleTypeaheadKeyUp(event)) {
      return;
    }

    interactionProps.onKeyUp?.(event);
  };
  const registrationOwner = {};
  const focusNode = state<{ current: HTMLElement | null }>({ current: null })();
  const setNode = (node: HTMLElement | null) => {
    const previousNode = focusNode.current;
    focusNode.current = node;
    const virtualPlacement =
      scopedVirtualPlacement ??
      (node ? resolveVirtualCompositePlacement(node) : null);
    if (virtualPlacement && !scopedVirtualPlacement) {
      placement.index = virtualPlacement.index;
      placement.setSize = virtualPlacement.setSize;
    }
    const resolvedIndex = virtualPlacement?.index ?? surfaceIndex;
    registerCompositeNode(
      placement,
      collection,
      node,
      {
        index: resolvedIndex,
        setSize: virtualPlacement?.setSize ?? placement.setSize,
        disabled,
        text: itemText,
      },
      registrationOwner,
      virtualPlacement ? undefined : orderHandle
    );
    if (!node && previousNode) {
      repairFocusForRemovedItem({
        collection,
        index: resolvedIndex,
        setSize: virtualPlacement?.setSize ?? placement.setSize,
        loop: true,
        node: previousNode,
        setCurrentIndex: content.setCurrentIndex,
      });
    }
    content.restoreItemFocus(resolvedIndex, node);
    repairFocusForDisabledItem({
      collection,
      disabled,
      index: resolvedIndex,
      loop: true,
      node,
      setCurrentIndex: content.setCurrentIndex,
    });
  };
  const refHandler = composeRefs(
    ref as Ref<HTMLElement> | undefined,
    (asChild ? readMenubarChildRef(children) : undefined) as
      | Ref<HTMLElement>
      | undefined,
    setNode
  );
  const finalProps = mergeComponentProps(callerProps, {
    ...interactionProps,
    onKeyDown: handleKeyDown,
    onKeyUp: handleKeyUp,
    ...itemFocusProps,
    ref: refHandler,
    id: surfaceId,
    role: 'menuitem',
    ...(disabled && !asChild ? { disabled: true } : {}),
    'aria-disabled': disabled ? 'true' : undefined,
    'data-slot': 'menubar-item',
    'data-disabled': disabled ? 'true' : undefined,
    tabIndex: disabled ? -1 : itemFocusProps.tabIndex,
    ...focusRepairProps,
    onFocus: (event: FocusEvent) => {
      focusRepairProps.onFocus(event);
      if (!disabled) {
        content.setCurrentIndex(
          scopedVirtualPlacement?.index ?? placement.index
        );
      }
    },
    onPointerEnter: (event: PointerEvent) => {
      // An open submenu of a sibling closes.
      if (root.getOpenPath().length > content.path.length) {
        const item = event.currentTarget as HTMLElement;
        followHoverIntent(event, root.getOpenPath, () => {
          // First, so that the closing submenu does not send focus back to
          // its trigger.
          item.focus({ preventScroll: true });
          root.setOpenPath(content.path);
        });
      }
    },
    onPointerLeave: cancelHoverIntent,
  });

  if (asChild) {
    return (
      <Slot
        asChild
        {...withDefaultNativeButtonType(children, finalProps, typeProp)}
        children={children}
      />
    );
  }

  return (
    <button type={typeProp ?? 'button'} {...nativeButtonProps(finalProps)}>
      {children}
    </button>
  );
}

/**
 * Renders a part of `menubar`.
 */
export function MenubarSub(props: MenubarSubProps) {
  const content = readMenubarContentContext();
  const renderContext = readMenubarContentRenderContext();
  const placement = state<{ index: number; setSize?: number }>({ index: -1 })();
  const scopedVirtualPlacement = claimVirtualCompositePlacement(
    placement,
    renderContext.claimSurfaceIndex,
    renderContext.virtualIdentity
  );
  const resolvedPlacement = scopedVirtualPlacement ?? placement;
  const surfaceIndex = resolvedPlacement.index;
  const subKey = props.value ?? `sub-${surfaceIndex}`;
  const overlayIdentity = state<object>({})();
  const triggerId = resolvePartId(
    content.contentId,
    `sub-trigger-${surfaceIndex}`
  );
  const contentId = resolvePartId(
    content.contentId,
    `sub-content-${surfaceIndex}`
  );
  const idAssociation = createMenubarIdAssociation(
    overlayIdentity,
    triggerId,
    contentId
  );
  const subContext: MenubarSubContextValue = {
    surfaceIndex,
    placement: resolvedPlacement,
    ownPlacement: placement,
    triggerId,
    contentId,
    path: [...content.path, subKey],
    overlayIdentity,
    idAssociation,
  };

  return (
    <MenubarSubContext {...ssrAttributeRootProps} value={subContext}>
      <MenubarSubScopeView>{props.children}</MenubarSubScopeView>
    </MenubarSubContext>
  );
}

/**
 * Renders a part of `menubar`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function MenubarSubTrigger(
  props: MenubarSubTriggerProps
): JSX.Element | null;
export function MenubarSubTrigger(
  props: MenubarSubTriggerAsChildProps
): JSX.Element | null;
export function MenubarSubTrigger(
  props: MenubarSubTriggerProps | MenubarSubTriggerAsChildProps
) {
  const {
    asChild,
    children,
    disabled: disabledProp,
    onPress,
    ref,
    textValue,
    type: typeProp,
    ...rest
  } = props;
  const disabled = resolveCompositeDisabled(
    children,
    disabledProp,
    asChild === true
  );
  const callerProps = omitMenubarStateAriaProps(rest, [
    'aria-disabled',
    'aria-expanded',
    'aria-haspopup',
  ]);
  const content = readMenubarContentContext();
  const sub = readMenubarSubContext();
  const scopedTriggerPlacement = sub.placement;
  const orderHandle = createCompositeOrderHandle(sub.ownPlacement);
  const surfaceIndex = sub.ownPlacement.order ?? sub.surfaceIndex;

  const root = readOptionalMenubarRootContext();

  if (!root) {
    return null;
  }

  const { currentIndex, disabledItemIndexes, itemCount } =
    resolveMenubarContentState(content);
  const itemText = resolveMenuItemText(children, textValue);
  const collection = getCompositeCollection(content.contentId);
  const nav = rovingFocus({
    currentIndex,
    itemCount: Math.max(itemCount, 1),
    orientation: 'vertical',
    loop: true,
    isDisabled: (index) => disabledItemIndexes.includes(index),
    onNavigate: (index) => {
      content.setCurrentIndex(index);
      content.focusItem(index);
    },
  });
  const isOpen = () => pathIsOpen(root.getOpenPath(), sub.path);
  const pointerOpen = createPointerOpenClaim();
  const interactionProps = pressable({
    disabled,
    onPress: (event) => {
      runCancelablePress(event, onPress, () => {
        content.setCurrentIndex(surfaceIndex);
        const keepOpen = pointerOpen.consume(event, root.getOpenPath());
        const closes = isOpen() && !keepOpen;
        root.setOpenPath(closes ? content.path : sub.path);
        if (closes) getOverlayNodes(sub.overlayIdentity).trigger?.focus();
      });
    },
    isNativeButton: false,
  });
  const focusRepairProps = compositeItemFocusProps();
  const registrationOwner = {};
  const focusNode = state<{ current: HTMLElement | null }>({ current: null })();
  const setNode = (node: HTMLElement | null) => {
    const previousNode = focusNode.current;
    focusNode.current = node;
    if (node)
      sub.idAssociation.automatic.controls =
        (rest as Record<string, unknown>)['aria-controls'] === undefined;
    const virtualPlacement =
      scopedTriggerPlacement ??
      (node ? resolveVirtualCompositePlacement(node) : null);
    if (virtualPlacement && !scopedTriggerPlacement) {
      sub.placement.index = virtualPlacement.index;
      sub.placement.setSize = virtualPlacement.setSize;
    }
    const resolvedIndex = virtualPlacement?.index ?? surfaceIndex;
    const virtual =
      sub.ownPlacement.virtualIdentity !== undefined ||
      (node !== null && resolveVirtualCompositePlacement(node) !== null);
    registerOverlayNode(
      sub.overlayIdentity,
      'trigger',
      node,
      registrationOwner
    );
    sub.idAssociation.sync();
    registerCompositeNode(
      sub.ownPlacement,
      collection,
      node,
      {
        index: resolvedIndex,
        setSize: virtualPlacement?.setSize ?? sub.placement.setSize,
        disabled,
        text: itemText,
      },
      registrationOwner,
      virtual ? undefined : orderHandle
    );
    if (!node && previousNode) {
      repairFocusForRemovedItem({
        collection,
        index: resolvedIndex,
        setSize: virtualPlacement?.setSize ?? sub.placement.setSize,
        loop: true,
        node: previousNode,
        setCurrentIndex: content.setCurrentIndex,
      });
    }
    content.restoreItemFocus(resolvedIndex, node);
    repairFocusForDisabledItem({
      collection,
      disabled,
      index: resolvedIndex,
      loop: true,
      node,
      setCurrentIndex: content.setCurrentIndex,
    });
  };
  const refHandler = composeRefs(
    ref as Ref<HTMLElement> | undefined,
    (asChild ? readMenubarChildRef(children) : undefined) as
      | Ref<HTMLElement>
      | undefined,
    setNode
  );
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!disabled && content.handleTypeaheadKeyDown(event)) {
      return;
    }

    interactionProps.onKeyDown?.(event);

    const openKey =
      resolveTextDirection(event) === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    if (!event.defaultPrevented && event.key === openKey) {
      event.preventDefault();
      content.setCurrentIndex(surfaceIndex);
      root.setOpenPath(sub.path);
    }
  };
  const handleKeyUp = (event: KeyboardEvent) => {
    if (content.handleTypeaheadKeyUp(event)) {
      return;
    }

    interactionProps.onKeyUp?.(event);
  };
  const itemFocusProps = nav.item(surfaceIndex);
  const finalProps = mergeComponentProps(callerProps, {
    ...interactionProps,
    onKeyDown: handleKeyDown,
    onKeyUp: handleKeyUp,
    ...itemFocusProps,
    ref: refHandler,
    id: sub.triggerId,
    role: 'menuitem',
    ...(disabled && !asChild ? { disabled: true } : {}),
    'aria-haspopup': 'menu',
    'aria-expanded': isOpen() ? 'true' : 'false',
    'aria-disabled': disabled ? 'true' : undefined,
    'aria-controls': sub.idAssociation.controlledContentId,
    'data-slot': 'menubar-sub-trigger',
    'data-state': isOpen() ? 'open' : 'closed',
    'data-disabled': disabled ? 'true' : undefined,
    tabIndex: disabled ? -1 : itemFocusProps.tabIndex,
    ...focusRepairProps,
    onFocus: (event: FocusEvent) => {
      focusRepairProps.onFocus(event);
      if (!disabled) {
        content.setCurrentIndex(surfaceIndex);
      }
    },
    onPointerEnter: (event: PointerEvent) => {
      const open = () => {
        const path = [...sub.path];
        pointerOpen.record(!disabled && !isOpen() ? path : null);
        if (!disabled) {
          content.setCurrentIndex(surfaceIndex);
          root.setOpenPath(path);
        }
      };
      const siblingOpen =
        root.getOpenPath().length > content.path.length && !isOpen();
      if (siblingOpen) followHoverIntent(event, root.getOpenPath, open);
      else open();
    },
    onPointerLeave: cancelHoverIntent,
  });
  registerSsrPartId(finalProps, sub.idAssociation.ssrTriggerId);
  setSsrIdAssociation(
    finalProps,
    'aria-controls',
    sub.idAssociation.ssrContentId,
    (rest as Record<string, unknown>)['aria-controls'] === undefined
  );
  const nativeId = (finalProps as Record<string, unknown>).id;
  if (typeof nativeId === 'function') {
    (finalProps as Record<string, unknown>).id = () => {
      const id = nativeId();
      queueMicrotask(() => sub.idAssociation.sync());
      return id;
    };
  }

  if (asChild) {
    return (
      <Slot
        asChild
        {...withDefaultNativeButtonType(children, finalProps, typeProp)}
        children={children}
      />
    );
  }

  return (
    <button type={typeProp ?? 'button'} {...nativeButtonProps(finalProps)}>
      {children}
    </button>
  );
}
