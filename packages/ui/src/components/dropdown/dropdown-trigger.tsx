import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  nativeButtonProps,
  withDefaultNativeButtonType,
} from '../_internal/native-control';
import { Slot } from '@askrjs/askr/foundations/structures';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { mergeComponentProps } from '../_internal/component-props';
import { requestLastItemFocus } from '../_internal/focus';
import { setSsrIdAssociation } from '../_internal/ssr-id-association';
import { pressable } from '@askrjs/askr/foundations/interactions';
import { registerOverlayNode } from '../_internal/overlay';
import { runCancelablePress } from '../_internal/press';
import {
  omitDropdownStateAriaProps,
  readDropdownChildRef,
  readDropdownRootContext,
} from './dropdown.shared';
import type {
  DropdownPortalProps,
  DropdownTriggerAsChildProps,
  DropdownTriggerProps,
} from './dropdown.types';

/**
 * Renders the `dropdown-trigger` part of `dropdown`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function DropdownTrigger(
  props: DropdownTriggerProps
): JSX.Element | null;
export function DropdownTrigger(
  props: DropdownTriggerAsChildProps
): JSX.Element | null;
export function DropdownTrigger(
  props: DropdownTriggerProps | DropdownTriggerAsChildProps
) {
  const {
    asChild,
    children,
    disabled = false,
    onPress,
    ref,
    size,
    type: typeProp,
    variant,
    ...rest
  } = props;
  const root = readDropdownRootContext();
  const childRef = asChild ? readDropdownChildRef(children) : undefined;
  const callerProps = omitDropdownStateAriaProps(rest, [
    'aria-expanded',
    'aria-haspopup',
    'aria-disabled',
  ]);
  const overlayNodeOwner = {};
  const interactionProps = pressable({
    disabled,
    onPress: (event) => {
      runCancelablePress(event, onPress, () => {
        requestLastItemFocus(root.overlayIdentity, false);
        root.setOpen(!root.open);
      });
    },
    isNativeButton: !asChild,
  });
  const handleKeyDown = (event: KeyboardEvent) => {
    interactionProps.onKeyDown?.(event);

    if (
      !event.defaultPrevented &&
      !disabled &&
      (event.key === 'ArrowDown' || event.key === 'ArrowUp')
    ) {
      event.preventDefault();
      requestLastItemFocus(
        root.overlayIdentity,
        !root.open && event.key === 'ArrowUp'
      );
      root.setOpen(true);
      // A controlled owner may refuse. The request ends with this key press,
      // or a later open from code would focus the last item.
      queueMicrotask(() => {
        if (!root.isOpen()) {
          requestLastItemFocus(root.overlayIdentity, false);
        }
      });
    }
  };
  const setNode = (node: HTMLElement | null) => {
    if (node)
      root.idAssociation.automatic.controls =
        (rest as Record<string, unknown>)['aria-controls'] === undefined;
    registerOverlayNode(
      root.overlayIdentity,
      'trigger',
      node,
      overlayNodeOwner
    );
    root.idAssociation.sync();
  };
  const refHandler =
    asChild || ref
      ? composeRefs(
          ref as Ref<HTMLElement>,
          childRef as Ref<HTMLElement>,
          setNode
        )
      : setNode;
  const finalProps = mergeComponentProps(callerProps, {
    ...interactionProps,
    onKeyDown: handleKeyDown,
    ref: refHandler,
    'aria-haspopup': 'menu',
    'aria-expanded': root.open ? 'true' : 'false',
    'aria-controls': root.controlledContentId,
    'data-slot': 'dropdown-trigger',
    'data-disabled': disabled ? 'true' : undefined,
    'data-size': size && size !== 'md' ? size : undefined,
    'data-state': root.open ? 'open' : 'closed',
    'data-variant': variant && variant !== 'default' ? variant : undefined,
  });

  setSsrIdAssociation(
    finalProps,
    'aria-controls',
    root.idAssociation.ssrContentId,
    (rest as Record<string, unknown>)['aria-controls'] === undefined
  );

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
 * Renders a part of `dropdown`.
 */
export function DropdownPortal(props: DropdownPortalProps): JSX.Element | null {
  const root = readDropdownRootContext();

  return root.portal.render({
    children: props.children,
  }) as JSX.Element | null;
}
