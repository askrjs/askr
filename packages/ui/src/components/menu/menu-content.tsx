import type { JSX } from '@askrjs/askr/jsx-runtime';
import type { Ref } from '@askrjs/askr/foundations/utilities';
import { nativeRef } from '../_internal/native-ref';
import { Slot } from '@askrjs/askr/foundations/structures';
import { mergeComponentProps } from '../_internal/component-props';
import { moveFocusOutsideCompositeWithTab } from '../_internal/focus';
import { getMenuCollection } from '../_internal/menu';
import { handleBoundaryKeyDown } from '../_internal/boundary-focus';
import {
  omitMenuStateAriaProps,
  readMenuRootContext,
  resolveMenuSlotRef,
} from './menu.shared';
import type { MenuContentAsChildProps, MenuContentProps } from './menu.types';

/**
 * Renders the `menu-content` part of `menu` with `role="menu"`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function MenuContent(props: MenuContentProps): JSX.Element;
export function MenuContent(props: MenuContentAsChildProps): JSX.Element;
export function MenuContent(props: MenuContentProps | MenuContentAsChildProps) {
  const { asChild, children, ref, ...rest } = props;
  const root = readMenuRootContext();
  const callerProps =
    root.orientation === 'both'
      ? rest
      : omitMenuStateAriaProps(rest, ['aria-orientation']);
  const finalProps = mergeComponentProps(callerProps, {
    ref: resolveMenuSlotRef(asChild, children, ref as Ref<Element>),
    'data-slot': 'menu-content',
    'data-orientation': root.orientation,
    role: 'menu',
    'aria-orientation':
      root.orientation === 'both' ? undefined : root.orientation,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      if (root.handleTypeaheadKeyDown(event)) {
        return;
      }

      handleBoundaryKeyDown(event, {
        itemCount: root.resolvedState.itemCount,
        collection: getMenuCollection(root.menuId),
        onNavigate: (index) => {
          root.setCurrentIndex(index);
          root.focusItem(index);
        },
      });
      if (event.defaultPrevented) {
        return;
      }

      root.navigation.container.onKeyDown?.(event);

      if (!event.defaultPrevented) {
        moveFocusOutsideCompositeWithTab(
          event,
          event.currentTarget as HTMLElement
        );
      }
    },
  });

  if (asChild) {
    return <Slot asChild {...finalProps} children={children as JSX.Element} />;
  }

  return (
    <div {...finalProps} ref={nativeRef<HTMLDivElement>(props)}>
      {children}
    </div>
  );
}
