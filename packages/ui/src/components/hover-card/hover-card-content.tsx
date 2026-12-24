import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  registerRenderedPartId,
  setSsrIdAssociation,
} from '../_internal/ssr-id-association';
import { Presence, Slot } from '@askrjs/askr/foundations/structures';
import { composeRefs, type Ref } from '@askrjs/askr/foundations/utilities';
import { mergeComponentProps } from '../_internal/component-props';
import { DismissableLayer } from '../dismissable-layer';
import {
  dismissPopupWithTab,
  getActiveElement,
  getTabbableElements,
} from '../_internal/focus';
import {
  readHoverCardChildRef,
  readHoverCardRootContext,
  resolveHoverCardPositionOptions,
} from './hover-card.shared';
import type {
  HoverCardContentAsChildProps,
  HoverCardContentProps,
} from './hover-card.types';

/**
 * Renders the `hover-card-content` part of `hover-card` with `role="dialog"`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function HoverCardContent(
  props: HoverCardContentProps
): JSX.Element | null;
export function HoverCardContent(
  props: HoverCardContentAsChildProps
): JSX.Element | null;
export function HoverCardContent(
  props: HoverCardContentProps | HoverCardContentAsChildProps
) {
  const {
    asChild,
    children,
    forceMount = false,
    ref,
    side = 'bottom',
    align = 'center',
    sideOffset = 6,
    ...rest
  } = props;
  const root = readHoverCardRootContext();
  const childRef = asChild ? readHoverCardChildRef(children) : undefined;
  const position = resolveHoverCardPositionOptions({
    side,
    align,
    sideOffset,
  });
  const motion = motionSurface(root.open, forceMount);
  const finalProps = mergeComponentProps(rest, {
    ref: composeRefs(
      ref as Ref<HTMLElement> | undefined,
      childRef as Ref<HTMLElement> | undefined,
      (node: HTMLElement | null) => {
        root.setContentNode(
          node,
          (rest as Record<string, unknown>)['aria-labelledby'] === undefined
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
    // A HoverCard is an interactive dialog tied to its trigger.  Exposing the
    // trigger as the accessible name keeps the relationship intact for both
    // the inline and portal-rendered content paths.
    'aria-labelledby': root.triggerId,
    tabIndex: -1,
    'data-slot': 'hover-card-content',
    'data-state': root.open ? 'open' : 'closed',
    'data-side': position.side,
    'data-align': position.align,
    'data-side-offset': String(position.sideOffset),
    onPointerEnter: () => {
      root.cancelClose();
    },
    onPointerLeave: () => {
      root.scheduleClose();
    },
    onMouseEnter: () => {
      root.cancelClose();
    },
    onMouseLeave: () => {
      root.scheduleClose();
    },
    onMouseOver: () => {
      root.cancelClose();
    },
    onMouseOut: () => {
      root.scheduleClose();
    },
    onFocusIn: () => {
      root.cancelClose();
    },
    onFocusOut: (event: FocusEvent) => {
      const content = root.getContentNode();
      const next =
        event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (!content || !next || !content.contains(next)) {
        root.scheduleClose();
      }
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const content = root.getContentNode();
      const trigger = root.getTriggerNode();
      if (!content) {
        return;
      }
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        root.requestTriggerFocus();
        root.setOpen(false);
        queueMicrotask(() => {
          queueMicrotask(() => {
            (
              root.getTriggerNode() ??
              content.ownerDocument.getElementById(root.triggerId)
            )?.focus();
          });
        });
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      const tabbable = getTabbableElements(content);
      const active = getActiveElement(content.ownerDocument);
      if (event.shiftKey && active === tabbable[0] && trigger) {
        event.preventDefault();
        root.requestTriggerFocus();
        root.setOpen(false);
        queueMicrotask(() => {
          queueMicrotask(() => {
            (
              root.getTriggerNode() ??
              content.ownerDocument.getElementById(root.triggerId)
            )?.focus();
          });
        });
        return;
      }
      if (!event.shiftKey && active === tabbable[tabbable.length - 1]) {
        dismissPopupWithTab(event, trigger, [content], () =>
          root.setOpen(false)
        );
      }
    },
  });
  motion.bind(finalProps);
  registerRenderedPartId(finalProps, root.ssrContent, motion.mounted);
  setSsrIdAssociation(
    finalProps,
    'aria-labelledby',
    root.ssrTrigger,
    (rest as Record<string, unknown>)['aria-labelledby'] === undefined
  );
  const contentNode = asChild ? (
    <Slot asChild {...finalProps} children={children} />
  ) : (
    <div {...finalProps}>{children}</div>
  );

  root.registerContentPosition(position);

  return (
    <Presence present={motion.mounted}>
      <DismissableLayer
        disabled={!root.open}
        onEscapeKeyDown={() => root.requestTriggerFocus()}
        onDismiss={() => root.setOpen(false)}
      >
        {contentNode}
      </DismissableLayer>
    </Presence>
  );
}
