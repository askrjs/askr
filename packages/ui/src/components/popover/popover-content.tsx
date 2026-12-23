import { syncPersistentOverlayFocus } from '../_internal/overlay-focus';
import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import { Presence, Slot } from '@askrjs/askr/foundations/structures';
import {
  composeRefs,
  mergeProps,
  type Ref,
} from '@askrjs/askr/foundations/utilities';
import { DismissableLayer } from '../dismissable-layer';
import { FocusScope } from '../focus-scope';
import {
  registerRenderedPartId,
  setSsrIdAssociation,
} from '../_internal/ssr-id-association';
import {
  omitPopoverStateAriaProps,
  readPopoverChildRef,
  readPopoverRootContext,
  resolvePopoverPositionOptions,
} from './popover.shared';
import type {
  PopoverContentAsChildProps,
  PopoverContentProps,
} from './popover.types';

/**
 * Renders the `popover-content` part of `popover` with `role="dialog"`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function PopoverContent(props: PopoverContentProps): JSX.Element | null;
export function PopoverContent(
  props: PopoverContentAsChildProps
): JSX.Element | null;
export function PopoverContent(
  props: PopoverContentProps | PopoverContentAsChildProps
) {
  const {
    asChild,
    children,
    forceMount = false,
    ref,
    side = 'bottom',
    align = 'center',
    sideOffset = 0,
    width,
    ...rest
  } = props;
  const root = readPopoverRootContext();
  const callerProps = omitPopoverStateAriaProps(rest, ['role']);
  const position = resolvePopoverPositionOptions({
    side,
    align,
    sideOffset,
  });
  const restDomProps = rest as Record<string, unknown>;
  const explicitAriaLabel =
    typeof restDomProps['aria-label'] === 'string'
      ? (restDomProps['aria-label'] as string)
      : undefined;
  const explicitAriaLabelledBy =
    typeof restDomProps['aria-labelledby'] === 'string'
      ? (restDomProps['aria-labelledby'] as string)
      : undefined;
  const autoAriaLabelledBy = explicitAriaLabel
    ? undefined
    : (explicitAriaLabelledBy ?? root.triggerId);

  root.registerContentPosition(position);

  const motion = motionSurface(root.open, forceMount);
  syncPersistentOverlayFocus(root.open, root.getContentNode);
  const finalProps = mergeProps(callerProps, {
    ref: composeRefs(
      ref as Ref<HTMLElement> | undefined,
      (asChild ? readPopoverChildRef(children) : undefined) as
        | Ref<HTMLElement>
        | undefined,
      (node: HTMLElement | null) => {
        root.setContentNode(
          node,
          restDomProps['aria-labelledby'] === undefined && !explicitAriaLabel
        );

        if (node && root.open) {
          root.syncPosition();
        } else {
          root.clearPosition();
        }
      }
    ),
    id: root.contentId,
    role: 'dialog',
    'aria-labelledby': autoAriaLabelledBy,
    tabIndex: -1,
    'data-slot': 'popover-content',
    'data-state': root.open ? 'open' : 'closed',
    'data-side': position.side,
    'data-align': position.align,
    'data-side-offset': String(position.sideOffset),
    'data-width': width,
  });
  motion.bind(finalProps);
  registerRenderedPartId(finalProps, root.ssrContent, motion.mounted);
  setSsrIdAssociation(
    finalProps,
    'aria-labelledby',
    root.ssrTrigger,
    restDomProps['aria-labelledby'] === undefined && !explicitAriaLabel
  );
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
        restoreFocusTarget={root.getTriggerNode}
      >
        <DismissableLayer
          disabled={!root.open}
          onPointerDownOutside={(event) => {
            // The trigger sits outside the content layer in the DOM, but a
            // pointer press on it is the popover's toggle action. Let its
            // click handler observe the current open state and close it.
            if (root.isTriggerTarget(event.target)) {
              event.preventDefault();
            }
          }}
          onDismiss={() => {
            root.setOpen(false);
          }}
        >
          {contentNode}
        </DismissableLayer>
      </FocusScope>
    </Presence>
  );
}
