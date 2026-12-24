import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  nativeButtonProps,
  withDefaultNativeButtonType,
} from '../_internal/native-control';
import { mergeComponentProps } from '../_internal/component-props';
import { defineScope, readScope, state } from '@askrjs/askr';
import { Slot, Presence } from '@askrjs/askr/foundations/structures';
import { controllableState } from '@askrjs/askr/foundations/state';
import {
  composeRefs,
  mergeProps,
  type Ref,
} from '@askrjs/askr/foundations/utilities';
import { pressable } from '@askrjs/askr/foundations/interactions';
import { resolveCompoundId } from '../_internal/id';
import {
  createControlledPart,
  type ControlledPart,
} from '../_internal/controlled-part';
import {
  registerRenderedPartId,
  setSsrIdAssociation,
  ssrAttributeRootProps,
} from '../_internal/ssr-id-association';
import type {
  CollapsibleContentAsChildProps,
  CollapsibleContentProps,
  CollapsibleProps,
  CollapsibleTriggerAsChildProps,
  CollapsibleTriggerProps,
} from './collapsible.types';

type CollapsibleRootContextValue = {
  open: boolean;
  setOpen: (open: boolean) => void;
  disabled: boolean;
  contentId: string;
  controlled: ControlledPart;
};

const CollapsibleRootContext = defineScope<CollapsibleRootContextValue | null>(
  null
);

function resolveCollapsibleContentId(props: CollapsibleProps): string {
  return resolveCompoundId('collapsible-content', props.id, [
    props.defaultOpen ? 'open' : 'closed',
    props.disabled ? 'disabled' : 'enabled',
    props.children,
  ]);
}

function readCollapsibleRootContext(): CollapsibleRootContextValue {
  const context = readScope(CollapsibleRootContext);

  if (!context) {
    throw new Error('Collapsible components must be used within <Collapsible>');
  }

  return context;
}

function readCollapsibleChildRef(children: unknown): Ref<Element> | undefined {
  return (children as { props?: { ref?: Ref<Element> } } | null)?.props?.ref;
}

/**
 * Renders a part of `collapsible`.
 */
export function Collapsible(props: CollapsibleProps) {
  const {
    id,
    children,
    open,
    defaultOpen = false,
    onOpenChange,
    disabled = false,
  } = props;

  const openState = controllableState({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });
  const contentId = resolveCollapsibleContentId({
    id,
    children,
    open,
    defaultOpen,
    onOpenChange,
    disabled,
  });
  const rootContext: CollapsibleRootContextValue = {
    open: openState(),
    setOpen: openState.set,
    disabled,
    contentId,
    controlled: createControlledPart(),
  };

  return (
    <CollapsibleRootContext value={rootContext} {...ssrAttributeRootProps}>
      {children as JSX.Element}
    </CollapsibleRootContext>
  );
}

/**
 * Renders the `collapsible-trigger` part of `collapsible`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function CollapsibleTrigger(props: CollapsibleTriggerProps): JSX.Element;
export function CollapsibleTrigger(
  props: CollapsibleTriggerAsChildProps
): JSX.Element;
export function CollapsibleTrigger(
  props: CollapsibleTriggerProps | CollapsibleTriggerAsChildProps
) {
  const {
    asChild,
    children,
    ref,
    'aria-expanded': _ariaExpanded,
    'aria-disabled': _ariaDisabled,
    ...rest
  } = props;
  const root = readCollapsibleRootContext();
  const childRef = asChild ? readCollapsibleChildRef(children) : undefined;
  const focusRestore = state({ pending: false })();
  const restoreFocusRef = (node: Element | null) => {
    if (node && focusRestore.pending) {
      focusRestore.pending = false;
      // Only recover focus that the replaced trigger dropped on the body.
      const active = node.ownerDocument.activeElement;
      if (!active || active === node.ownerDocument.body) {
        (node as HTMLElement).focus?.();
      }
    }
  };
  // Leaving the trigger gives the claim up. A trigger that was replaced is no
  // longer connected and keeps it.
  const releaseFocusClaim = (event: Event) => {
    const trigger = event.currentTarget as Element;
    queueMicrotask(() => {
      if (
        trigger.isConnected &&
        trigger.ownerDocument.activeElement !== trigger
      ) {
        focusRestore.pending = false;
      }
    });
  };
  const toggleOpen = (event?: Event) => {
    if (
      event &&
      'currentTarget' in event &&
      event.currentTarget === document.activeElement
    ) {
      focusRestore.pending = true;
    }
    root.setOpen(!root.open);
    if (event && 'currentTarget' in event) {
      (event.currentTarget as HTMLElement | null)?.focus?.();
    }
  };
  const interactionProps = pressable({
    disabled: root.disabled,
    onPress: (event) => toggleOpen(event as Event),
    isNativeButton: !asChild,
  });
  const finalProps = mergeComponentProps(rest, {
    ...interactionProps,
    onBlur: releaseFocusClaim,
    ref: composeRefs(
      ref as Ref<Element>,
      childRef,
      restoreFocusRef,
      (node: Element | null) => {
        root.controlled.setTriggerNode(
          node,
          (rest as Record<string, unknown>)['aria-controls'] === undefined
        );
      }
    ),
    'data-slot': 'collapsible-trigger',
    'data-collapsible-trigger': 'true',
    'aria-expanded': root.open ? 'true' : 'false',
    'aria-controls': root.controlled.controlledContentId,
    'data-state': root.open ? 'open' : 'closed',
    'data-disabled': root.disabled ? 'true' : undefined,
  });
  setSsrIdAssociation(
    finalProps,
    'aria-controls',
    root.controlled.ssrContent,
    (rest as Record<string, unknown>)['aria-controls'] === undefined
  );

  if (asChild) {
    return (
      <Slot
        asChild
        {...withDefaultNativeButtonType(children, finalProps)}
        children={children}
      />
    );
  }

  return (
    <button type="button" {...nativeButtonProps(finalProps)}>
      {children}
    </button>
  );
}

/**
 * Renders the `collapsible-content` part of `collapsible`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function CollapsibleContent(
  props: CollapsibleContentProps
): JSX.Element | null;
export function CollapsibleContent(
  props: CollapsibleContentAsChildProps
): JSX.Element | null;
export function CollapsibleContent(
  props: CollapsibleContentProps | CollapsibleContentAsChildProps
) {
  const { asChild, children, forceMount = false, ref, ...rest } = props;
  const root = readCollapsibleRootContext();
  const childRef = asChild ? readCollapsibleChildRef(children) : undefined;
  const motion = motionSurface(root.open, forceMount);
  const finalProps = mergeProps(rest, {
    ref: composeRefs(
      ref as Ref<Element> | undefined,
      childRef,
      (node: Element | null) => root.controlled.setContentNode(node)
    ),
    id: root.contentId,
    'data-slot': 'collapsible-content',
    'data-state': root.open ? 'open' : 'closed',
  });
  motion.bind(finalProps);
  // Only rendered content is a target for the trigger's `aria-controls`.
  registerRenderedPartId(
    finalProps,
    root.controlled.ssrContent,
    motion.mounted
  );

  return (
    <Presence present={motion.mounted}>
      {asChild ? (
        <Slot asChild {...finalProps} children={children} />
      ) : (
        <div {...finalProps}>{children}</div>
      )}
    </Presence>
  );
}
