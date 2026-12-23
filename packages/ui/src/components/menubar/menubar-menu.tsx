import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  nativeButtonProps,
  resolveCompositeDisabled,
  withDefaultNativeButtonType,
} from '../_internal/native-control';
import { getSignal, state } from '@askrjs/askr';
import { Slot } from '@askrjs/askr/foundations/structures';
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
} from '../_internal/focus';
import { createCompositeOrderHandle } from '../_internal/composite-order';
import { resolvePartId } from '../_internal/id';
import { createPointerOpenClaim } from '../_internal/trigger-press';
import { pathIsOpen } from '../_internal/hierarchical-menu';
import { resolveMenuItemText } from '../_internal/menu';
import {
  getOverlayNodes,
  getPersistentPortal,
  registerOverlayNode,
} from '../_internal/overlay';
import { runCancelablePress } from '../_internal/press';
import {
  claimVirtualCompositePlacement,
  resolveVirtualCompositePlacement,
  type CompositePlacement,
} from '../_internal/virtual-composite';
import {
  getCompositeCollection,
  registerCompositeNode,
} from '../_internal/composite';
import {
  readMenubarMenuContext,
  readMenubarRootContext,
  readMenubarRootRenderContext,
  createMenubarIdAssociation,
  MenubarMenuContext,
  MenubarRootContext,
  omitMenubarStateAriaProps,
  readMenubarChildRef,
  type MenubarMenuContextValue,
  type MenubarRootContextValue,
} from './menubar.shared';
import type {
  MenubarMenuProps,
  MenubarPortalProps,
  MenubarTriggerAsChildProps,
  MenubarTriggerProps,
} from './menubar.types';

function MenubarMenuScopeView(props: { children?: unknown }) {
  return <>{props.children}</>;
}

function MenubarPortalMenuScopeView(props: {
  children?: unknown;
  menuContext: MenubarMenuContextValue;
}) {
  return (
    <MenubarMenuContext {...ssrAttributeRootProps} value={props.menuContext}>
      <MenubarMenuScopeView>{props.children}</MenubarMenuScopeView>
    </MenubarMenuContext>
  );
}

function MenubarPortalRuntimeView(props: {
  children?: unknown;
  menuContext: MenubarMenuContextValue;
  rootContext: MenubarRootContextValue;
}) {
  return (
    <MenubarRootContext value={props.rootContext}>
      <MenubarPortalMenuScopeView menuContext={props.menuContext}>
        {props.children}
      </MenubarPortalMenuScopeView>
    </MenubarRootContext>
  );
}

/**
 * Renders a part of `menubar`.
 */
export function MenubarMenu(props: MenubarMenuProps) {
  const root = readMenubarRootContext();
  const renderContext = readMenubarRootRenderContext();
  const placement = state<CompositePlacement>({ index: -1 })();
  const scopedVirtualPlacement = claimVirtualCompositePlacement(
    placement,
    renderContext.claimMenuIndex,
    renderContext.virtualIdentity
  );
  const resolvedPlacement = scopedVirtualPlacement ?? placement;
  const menuIndex = resolvedPlacement.index;
  const menuKey = props.value ?? `menu-${menuIndex}`;
  const portalRecord = root.ensureMenuPortal(menuKey, getSignal());
  const triggerId = resolvePartId(root.menubarId, `trigger-${menuKey}`);
  const contentId = resolvePartId(root.menubarId, `content-${menuKey}`);
  const idAssociation = createMenubarIdAssociation(
    portalRecord.identity,
    triggerId,
    contentId
  );
  const menuContext: MenubarMenuContextValue = {
    menuKey,
    menuIndex,
    placement: resolvedPlacement,
    ownPlacement: placement,
    triggerId,
    contentId,
    portalId: resolvePartId(root.menubarId, `portal-${portalRecord.ordinal}`),
    overlayIdentity: portalRecord.identity,
    idAssociation,
    path: [menuKey],
  };

  return (
    <MenubarMenuContext {...ssrAttributeRootProps} value={menuContext}>
      <MenubarMenuScopeView>{props.children}</MenubarMenuScopeView>
    </MenubarMenuContext>
  );
}

/**
 * Renders a part of `menubar`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function MenubarTrigger(props: MenubarTriggerProps): JSX.Element | null;
export function MenubarTrigger(
  props: MenubarTriggerAsChildProps
): JSX.Element | null;
export function MenubarTrigger(
  props: MenubarTriggerProps | MenubarTriggerAsChildProps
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
  const root = readMenubarRootContext();
  const menu = readMenubarMenuContext();
  const scopedVirtualPlacement = menu.placement;
  const orderHandle = createCompositeOrderHandle(menu.ownPlacement);
  const menuIndex = menu.ownPlacement.order ?? menu.menuIndex;

  const { currentTriggerIndex, disabledTriggerIndexes } = root.resolvedState;
  const collection = getCompositeCollection(root.menubarId);
  const nav = rovingFocus({
    currentIndex: currentTriggerIndex,
    itemCount: Math.max(root.resolvedState.itemCount, 1),
    orientation: 'horizontal',
    loop: root.loop,
    isDisabled: (index) => disabledTriggerIndexes.includes(index),
    onNavigate: (index) => {
      root.setCurrentTriggerIndex(index);
      root.focusTrigger(index);
    },
  });
  const isOpen = () => pathIsOpen(root.getOpenPath(), menu.path);
  const itemText = resolveMenuItemText(children, textValue);
  const pointerOpen = createPointerOpenClaim();
  const interactionProps = pressable({
    disabled,
    onPress: (event) => {
      runCancelablePress(event, onPress, () => {
        root.setCurrentTriggerIndex(menuIndex);
        const keepOpen = pointerOpen.consume(event, root.getOpenPath());
        const closes = isOpen() && !keepOpen;
        root.setOpenPath(closes ? [] : menu.path);
        // Focus can be inside the menu that is going away.
        if (closes) getOverlayNodes(menu.overlayIdentity).trigger?.focus();
      });
    },
    isNativeButton: false,
  });
  const focusRepairProps = compositeItemFocusProps();
  const registrationOwner = {};
  const setNode = (node: HTMLElement | null) => {
    if (node)
      menu.idAssociation.automatic.controls =
        (rest as Record<string, unknown>)['aria-controls'] === undefined;
    const virtualPlacement =
      scopedVirtualPlacement ??
      (node ? resolveVirtualCompositePlacement(node) : null);
    if (virtualPlacement && !scopedVirtualPlacement) {
      menu.placement.index = virtualPlacement.index;
      menu.placement.setSize = virtualPlacement.setSize;
    }
    const resolvedIndex = virtualPlacement?.index ?? menuIndex;
    const virtual =
      menu.ownPlacement.virtualIdentity !== undefined ||
      (node !== null && resolveVirtualCompositePlacement(node) !== null);
    registerOverlayNode(
      menu.overlayIdentity,
      'trigger',
      node,
      registrationOwner
    );
    menu.idAssociation.sync();
    registerCompositeNode(
      menu.ownPlacement,
      collection,
      node,
      {
        index: resolvedIndex,
        setSize: virtualPlacement?.setSize ?? menu.placement.setSize,
        disabled,
        value: menu.menuKey,
        text: itemText,
      },
      registrationOwner,
      virtual ? undefined : orderHandle
    );
    root.restoreTriggerFocus(resolvedIndex, node);
    repairFocusForDisabledItem({
      collection,
      disabled,
      index: resolvedIndex,
      loop: root.loop,
      node,
      setCurrentIndex: root.setCurrentTriggerIndex,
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
    if (!disabled && root.handleTypeaheadKeyDown(event)) {
      return;
    }

    interactionProps.onKeyDown?.(event);

    if (!event.defaultPrevented && event.key === 'ArrowDown') {
      event.preventDefault();
      root.setCurrentTriggerIndex(menuIndex);
      root.setOpenPath(menu.path);
    }
  };
  const handleKeyUp = (event: KeyboardEvent) => {
    if (root.handleTypeaheadKeyUp(event)) {
      return;
    }

    interactionProps.onKeyUp?.(event);
  };
  const itemFocusProps = nav.item(menuIndex);
  const finalProps = mergeComponentProps(callerProps, {
    ...interactionProps,
    onKeyDown: handleKeyDown,
    onKeyUp: handleKeyUp,
    ...itemFocusProps,
    ref: refHandler,
    id: menu.triggerId,
    role: 'menuitem',
    ...(disabled && !asChild ? { disabled: true } : {}),
    'aria-haspopup': 'menu',
    'aria-expanded': isOpen() ? 'true' : 'false',
    'aria-disabled': disabled ? 'true' : undefined,
    'aria-controls': menu.idAssociation.controlledContentId,
    'data-slot': 'menubar-trigger',
    'data-disabled': disabled ? 'true' : undefined,
    'data-state': isOpen() ? 'open' : 'closed',
    tabIndex: disabled ? -1 : itemFocusProps.tabIndex,
    onFocus: (event: FocusEvent) => {
      focusRepairProps.onFocus(event);
      root.setCurrentTriggerIndex(menuIndex);
    },
    onBlur: focusRepairProps.onBlur,
    onPointerEnter: () => {
      const switches = !disabled && root.getOpenPath().length > 0;
      const path = [...menu.path];
      pointerOpen.record(switches && !isOpen() ? path : null);
      if (switches) {
        root.setCurrentTriggerIndex(menuIndex);
        root.setOpenPath(path);
      }
    },
  });
  registerSsrPartId(finalProps, menu.idAssociation.ssrTriggerId);
  setSsrIdAssociation(
    finalProps,
    'aria-controls',
    menu.idAssociation.ssrContentId,
    (rest as Record<string, unknown>)['aria-controls'] === undefined
  );
  const nativeId = (finalProps as Record<string, unknown>).id;
  if (typeof nativeId === 'function') {
    (finalProps as Record<string, unknown>).id = () => {
      const id = nativeId();
      queueMicrotask(() => menu.idAssociation.sync());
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

/**
 * Renders a part of `menubar`.
 */
export function MenubarPortal(props: MenubarPortalProps): JSX.Element | null {
  const root = readMenubarRootContext();
  const menu = readMenubarMenuContext();
  const portal = getPersistentPortal(menu.overlayIdentity);
  const open = pathIsOpen(root.getOpenPath(), menu.path);

  if (!open) {
    return portal.render({ children: null }) as JSX.Element | null;
  }

  return portal.render({
    children: (
      <MenubarPortalRuntimeView menuContext={menu} rootContext={root}>
        {props.children}
      </MenubarPortalRuntimeView>
    ),
  }) as JSX.Element | null;
}
