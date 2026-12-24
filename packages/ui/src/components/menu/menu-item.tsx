import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  nativeButtonProps,
  resolveCompositeDisabled,
  withDefaultNativeButtonType,
} from '../_internal/native-control';
import { state } from '@askrjs/askr';
import { Slot } from '@askrjs/askr/foundations/structures';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { mergeComponentProps } from '../_internal/component-props';
import { pressable } from '@askrjs/askr/foundations/interactions';
import {
  compositeItemFocusProps,
  repairFocusForDisabledItem,
  repairFocusForRemovedItem,
} from '../_internal/focus';
import {
  getMenuCollection,
  registerCollectionNode,
  resolveMenuItemText,
} from '../_internal/menu';
import { createCompositeOrderHandle } from '../_internal/composite-order';
import { resolvePartId } from '../_internal/id';
import {
  claimVirtualCompositePlacement,
  resolveVirtualCompositePlacement,
} from '../_internal/virtual-composite';
import { runCancelablePress } from '../_internal/press';
import {
  omitMenuStateAriaProps,
  readMenuChildRef,
  readMenuRenderContext,
  readMenuRootContext,
} from './menu.shared';
import type { MenuItemAsChildProps, MenuItemProps } from './menu.types';

/**
 * Renders the `menu-item` part of `menu` with `role="menuitem"`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function MenuItem(props: MenuItemProps): JSX.Element | null;
export function MenuItem(props: MenuItemAsChildProps): JSX.Element | null;
export function MenuItem(props: MenuItemProps | MenuItemAsChildProps) {
  const {
    asChild,
    children,
    disabled: disabledProp,
    onSelect,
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
  const root = readMenuRootContext();
  const renderContext = readMenuRenderContext();
  const childRef = asChild ? readMenuChildRef(children) : undefined;
  const callerProps = omitMenuStateAriaProps(rest, ['aria-disabled']);
  const placement = state<{ index: number; setSize?: number }>({ index: -1 })();
  const scopedVirtualPlacement = claimVirtualCompositePlacement(
    placement,
    renderContext.claimItemIndex,
    renderContext.virtualIdentity
  );
  const orderHandle = createCompositeOrderHandle(placement);
  const itemIndex = scopedVirtualPlacement?.index ?? placement.index;
  const itemId = resolvePartId(root.menuId, `item-${itemIndex}`);
  const itemText = resolveMenuItemText(children, textValue);
  const collection = getMenuCollection(root.menuId);
  const interactionProps = pressable({
    disabled,
    onPress: (event) => {
      runCancelablePress(event, onSelect, () => {
        root.setCurrentIndex(itemIndex);
      });
    },
    isNativeButton: false,
  });
  const itemFocusProps = root.navigation.item(itemIndex);
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!disabled && root.handleTypeaheadKeyDown(event)) {
      return;
    }

    interactionProps.onKeyDown?.(event);
  };
  const handleKeyUp = (event: KeyboardEvent) => {
    if (root.handleTypeaheadKeyUp(event)) {
      return;
    }

    interactionProps.onKeyUp?.(event);
  };
  const registrationOwner = {};
  const focusNode = state<{ current: HTMLElement | null }>({ current: null })();
  const focusRepairProps = compositeItemFocusProps();
  const finalProps = mergeComponentProps(callerProps, {
    ...interactionProps,
    onKeyDown: handleKeyDown,
    onKeyUp: handleKeyUp,
    ...itemFocusProps,
    ref: composeRefs(
      ref as Ref<HTMLElement> | undefined,
      childRef as Ref<HTMLElement> | undefined,
      (node: HTMLElement | null) => {
        const virtualPlacement =
          scopedVirtualPlacement ??
          (node ? resolveVirtualCompositePlacement(node) : null);
        if (virtualPlacement && !scopedVirtualPlacement) {
          placement.index = virtualPlacement.index;
          placement.setSize = virtualPlacement.setSize;
        }
        const resolvedIndex = virtualPlacement?.index ?? itemIndex;
        const previousNode = focusNode.current;
        focusNode.current = node;
        if (!node && previousNode) {
          repairFocusForRemovedItem({
            collection,
            index: resolvedIndex,
            setSize: virtualPlacement?.setSize ?? placement.setSize,
            loop: root.loop,
            node: previousNode,
            setCurrentIndex: root.setCurrentIndex,
          });
        }
        registerCollectionNode(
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
        root.restoreItemFocus(resolvedIndex, node);
        repairFocusForDisabledItem({
          collection,
          disabled,
          index: resolvedIndex,
          loop: root.loop,
          node,
          setCurrentIndex: root.setCurrentIndex,
        });
      }
    ),
    id: itemId,
    role: 'menuitem',
    'data-slot': 'menu-item',
    ...(disabled && !asChild ? { disabled: true } : {}),
    ...(disabled ? { 'aria-disabled': 'true', 'data-disabled': 'true' } : {}),
    tabIndex: disabled ? -1 : itemFocusProps.tabIndex,
    ...focusRepairProps,
    onFocus: (event: FocusEvent) => {
      focusRepairProps.onFocus(event);
      if (!disabled) {
        root.setCurrentIndex(scopedVirtualPlacement?.index ?? placement.index);
      }
    },
  });

  if (asChild) {
    return (
      <Slot
        asChild
        {...withDefaultNativeButtonType(children, finalProps, typeProp)}
        children={children as JSX.Element}
      />
    );
  }

  return (
    <button type={typeProp ?? 'button'} {...nativeButtonProps(finalProps)}>
      {children}
    </button>
  );
}
