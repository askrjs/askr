import { syncPersistentOverlayFocus } from '../_internal/overlay-focus';
import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import { Presence, Slot } from '@askrjs/askr/foundations/structures';
import {
  composeRefs,
  mergeProps,
  type Ref,
} from '@askrjs/askr/foundations/utilities';
import { DialogLayer } from '../dismissable-layer/dismissable-layer';
import { FocusScope } from '../focus-scope';
import {
  registerRenderedPartId,
  setSsrIdAssociation,
} from '../_internal/ssr-id-association';
import { readDialogChildRef, readDialogRootContext } from './dialog.shared';
import type {
  DialogContentAsChildProps,
  DialogContentProps,
} from './dialog.types';

const SSR_CHILDREN_BEFORE_ATTRS = Symbol.for('askr.ssr.children-before-attrs');

/**
 * Renders the `dialog-content` part of `dialog`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function DialogContent(props: DialogContentProps): JSX.Element | null;
export function DialogContent(
  props: DialogContentAsChildProps
): JSX.Element | null;
export function DialogContent(
  props: DialogContentProps | DialogContentAsChildProps
) {
  const {
    asChild,
    children,
    forceMount = false,
    role = 'dialog',
    ref,
    onEscapeKeyDown,
    onPointerDownOutside,
    onInteractOutside,
    onDismiss,
    restoreFocus,
    ...rest
  } = props;
  const childRef = asChild ? readDialogChildRef(children) : undefined;
  const {
    'aria-labelledby': labelledBy,
    'aria-describedby': describedBy,
    'aria-modal': _ariaModal,
    ...contentProps
  } = rest as JSX.IntrinsicElements['div'];
  const root = readDialogRootContext();
  const getRestoreTarget = () =>
    (typeof restoreFocus === 'function' ? restoreFocus() : restoreFocus) ??
    root.getTriggerNode();
  const setNode = (node: HTMLElement | null) => {
    root.setContentNode(node, {
      title: labelledBy === undefined,
      description: describedBy === undefined,
    });

    if (node && root.open) {
      root.syncPosition();
    } else {
      root.clearPosition();
    }
  };
  const refHandler = composeRefs(ref as Ref<HTMLElement>, childRef, setNode);
  const motion = motionSurface(root.open, forceMount);
  syncPersistentOverlayFocus(root.open, root.getContentNode);
  const finalProps = mergeProps(contentProps, {
    ref: refHandler,
    id: root.contentId,
    role,
    'aria-modal': root.modal ? 'true' : undefined,
    'aria-labelledby': labelledBy === undefined ? root.getTitleId : labelledBy,
    'aria-describedby':
      describedBy === undefined ? root.getDescriptionId : describedBy,
    'data-slot':
      (contentProps as Record<string, unknown>)['data-slot'] === 'sheet-content'
        ? 'sheet-content'
        : 'dialog-content',
    'data-state': root.open ? 'open' : 'closed',
  });
  motion.bind(finalProps);
  (finalProps as Record<PropertyKey, unknown>)[SSR_CHILDREN_BEFORE_ATTRS] =
    true;
  registerRenderedPartId(finalProps, root.ssrContent, motion.mounted);
  setSsrIdAssociation(
    finalProps,
    'aria-labelledby',
    root.ssrTitle,
    labelledBy === undefined
  );
  setSsrIdAssociation(
    finalProps,
    'aria-describedby',
    root.ssrDescription,
    describedBy === undefined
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
        trapped={root.modal && root.open}
        loop={root.modal && root.open}
        autoFocus={root.open}
        restoreFocus
        restoreFocusTarget={getRestoreTarget}
      >
        <DialogLayer
          getTriggerNode={root.getTriggerNode}
          disabled={!root.open}
          disableOutsidePointerEvents={root.modal}
          onEscapeKeyDown={onEscapeKeyDown}
          onPointerDownOutside={onPointerDownOutside}
          onInteractOutside={onInteractOutside}
          onDismiss={() => {
            if (onDismiss) {
              onDismiss();
              return;
            }

            root.setOpen(false);
          }}
        >
          {contentNode}
        </DialogLayer>
      </FocusScope>
    </Presence>
  );
}
