import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import { Presence, Slot } from '@askrjs/askr/foundations/structures';
import { mergeProps } from '@askrjs/askr/foundations/utilities';
import type { Ref } from '@askrjs/askr/foundations/utilities';
import { resolveAsChildRef } from '../_internal/slot-ref';
import {
  omitDialogStateAriaProps,
  readDialogRootContext,
} from './dialog.shared';
import type {
  DialogOverlayAsChildProps,
  DialogOverlayProps,
} from './dialog.types';

/**
 * Renders the `dialog-overlay` part of `dialog`.
 *
 * With `@askrjs/themes/default`, the overlay is fully styled out of the box
 * with the shared backdrop token, blur, stacking, and fade animation. Standard
 * Dialog and AlertDialog usage requires no additional overlay CSS; customize
 * the theme tokens instead of applying a competing background class.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function DialogOverlay(props: DialogOverlayProps): JSX.Element | null;
export function DialogOverlay(
  props: DialogOverlayAsChildProps
): JSX.Element | null;
export function DialogOverlay(
  props: DialogOverlayProps | DialogOverlayAsChildProps
) {
  const { asChild, children, forceMount = false, ref, ...rest } = props;
  const root = readDialogRootContext();
  const callerProps = omitDialogStateAriaProps(rest, ['aria-hidden']);
  const resolvedRef = asChild
    ? resolveAsChildRef(children, ref as Ref<Element> | undefined)
    : ref;
  const motion = motionSurface(root.open, forceMount);
  const finalProps = mergeProps(callerProps, {
    ...(resolvedRef === undefined ? {} : { ref: resolvedRef }),
    'data-slot': 'dialog-overlay',
    'data-state': root.open ? 'open' : 'closed',
    'data-dialog-overlay': 'true',
    'data-askr-overlay-stack-id': root.backdropStackId,
    'aria-hidden': 'true',
  });
  motion.bind(finalProps);

  return (
    <Presence present={motion.mounted}>
      {asChild ? (
        <Slot asChild {...finalProps} children={children} />
      ) : (
        <div {...finalProps} ref={finalProps.ref as Ref<HTMLDivElement>}>
          {children}
        </div>
      )}
    </Presence>
  );
}
