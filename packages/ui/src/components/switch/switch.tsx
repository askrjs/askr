import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  nativeButtonProps,
  withDefaultNativeButtonType,
} from '../_internal/native-control';
import { Slot } from '@askrjs/askr/foundations/structures';
import { controllableState } from '@askrjs/askr/foundations/state';
import {
  composeRefs,
  mergeProps,
  type Ref,
} from '@askrjs/askr/foundations/utilities';
import { checkablePress } from '../_internal/checkable-press';
import type { SwitchAsChildProps, SwitchButtonProps } from './switch.types';
import { formResetRef } from '../_internal/form-reset';
import {
  setCommittedDynamicStyleRule,
  setFallbackStyleRule,
} from '../_internal/dynamic-style';
import { cspNonce, state } from '@askrjs/askr';
import { task, watch } from '@askrjs/askr/resources';

function readSwitchChildRef(children: unknown): Ref<Element> | undefined {
  if (typeof children !== 'object' || children === null) return undefined;
  return (children as { props?: { ref?: Ref<Element> } }).props?.ref;
}

/** What the submission input answers with while it holds the focus. */
function readStandIn(host: HTMLElement, input: HTMLInputElement) {
  const labelledby = host.getAttribute('aria-labelledby') ?? undefined;
  const labels =
    (host as HTMLButtonElement).labels ?? (input.labels as NodeList);
  const text = Array.from(labels, (label) => label.textContent).join(' ');
  return {
    labelledby,
    label: labelledby
      ? undefined
      : (host.getAttribute('aria-label') ?? (text || host.textContent))?.trim(),
    describedby: host.getAttribute('aria-describedby') ?? undefined,
  };
}

/**
 * Calls `onDropped` when a DOM change leaves the input without the focus: a
 * move can drop it without a `blur`.
 */
function watchFocusKept(input: HTMLInputElement, onDropped: () => void) {
  const observer = new MutationObserver(() => {
    const root = input.getRootNode() as Document | ShadowRoot;
    if (!input.isConnected || root.activeElement !== input) onDropped();
  });
  // A mutation does not reach an observer outside its shadow tree.
  let root = input.getRootNode();
  while (root !== input) {
    observer.observe(root, { childList: true, subtree: true });
    if (!('host' in root)) break;
    root = (root as ShadowRoot).host.getRootNode();
  }
  return observer;
}

function readSwitchForm(props: {
  [attribute: string]: unknown;
  'attr:form'?: JSX.IntrinsicElements['input']['attr:form'];
  form?: string;
}) {
  return props['attr:form'] ?? props.form;
}

/**
 * Renders the `switch` part of `switch` with `role="switch"`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function Switch(props: SwitchButtonProps): JSX.Element;
export function Switch(props: SwitchAsChildProps): JSX.Element;
export function Switch(props: SwitchButtonProps | SwitchAsChildProps) {
  const {
    asChild,
    children,
    checked,
    defaultChecked = false,
    onCheckedChange,
    disabled = false,
    required = false,
    name,
    value = 'on',
    ref,
    type: typeProp,
    ...rest
  } = props;

  // A required control has to be rendered for the browser to focus it and show
  // its message, so it is made invisible instead of `hidden`. That waits for
  // the mount: server markup stays `hidden`, whether or not the page gets the
  // stylesheet that hides it otherwise.
  const mounted = state(false);
  task(() => {
    mounted.set(true);
  });
  const host = state<{
    node: HTMLElement | null;
    reported?: boolean;
    watching?: MutationObserver;
  }>({
    node: null,
  })();
  task(() => () => host.watching?.disconnect());
  // Set while the browser holds the focus on the submission input.
  const standIn = state<ReturnType<typeof readStandIn> | null>(null);
  setCommittedDynamicStyleRule(
    'switch:required-input',
    '[data-askr-switch-input="required"]',
    {
      // Keep the native size: after a keyboard submit, Firefox swallowed the
      // next clicks while its message was anchored to a 1px control.
      position: 'absolute',
      opacity: '0',
      'pointer-events': 'none',
    },
    cspNonce()
  );
  const nonce = cspNonce();

  const checkedState = controllableState({
    value: checked,
    defaultValue: defaultChecked,
    onChange: onCheckedChange,
  });
  const currentChecked = checkedState();
  const resetRef = formResetRef<Element>(() => {
    if (checked === undefined && checkedState() !== defaultChecked) {
      checkedState.set(defaultChecked);
    }
  });

  const interactionProps = checkablePress({
    disabled,
    onPress: (event) => {
      if (asChild && name) {
        const host = (event as Event).currentTarget as Element;
        const control = host.closest('label')?.control;
        // Avoid activating the submission checkbox again on a direct press.
        if (control && control === host.nextElementSibling) {
          event.preventDefault?.();
        }
      }
      checkedState.set(!currentChecked);
    },
  });
  // Read on every render, required or not.
  const isMounted = mounted();
  const exposed = required && isMounted;
  // Losing the focus this way does not always fire `blur`, so what the stand-in
  // changes also depends on the input still being able to hold it.
  const able = exposed && !disabled && Boolean(name);
  const standing = standIn();
  const stand = able ? standing : null;
  watch(
    () => able,
    (stillAble) => {
      if (!stillAble) standIn.set(null);
    }
  );
  const childRef = asChild ? readSwitchChildRef(children) : undefined;
  const formAssociation =
    readSwitchForm(rest) ??
    (asChild ? readSwitchForm(children.props) : undefined);
  const switchStateProps = {
    role: 'switch',
    'aria-checked': currentChecked ? 'true' : 'false',
    'aria-disabled': disabled ? 'true' : undefined,
    'aria-required': required ? 'true' : undefined,
    tabIndex: disabled ? -1 : 0,
    'data-slot': 'switch',
    'data-disabled': disabled ? 'true' : undefined,
    'data-state': currentChecked ? 'checked' : 'unchecked',
  };

  const ownHidden = (rest as { 'aria-hidden'?: 'true' })['aria-hidden'];
  const release = () => {
    host.watching?.disconnect();
    // Now, not on the next render: the switch may be next to take focus.
    if (ownHidden === undefined) host.node?.removeAttribute('aria-hidden');
    standIn.set(null);
  };
  const finalProps = mergeProps(rest, {
    ...interactionProps,
    ref: composeRefs(
      ref as Ref<Element> | undefined,
      childRef,
      resetRef,
      (node: Element | null) => {
        host.node = node as HTMLElement | null;
      }
    ),
    ...switchStateProps,
    // Moving the form can drop the input's focus without a `blur`.
    onFocus: release,
    'data-focus-visible': stand ? 'true' : undefined,
    // The input is the one switch while it stands in.
    'aria-hidden': stand ? 'true' : ownHidden,
    ...(!asChild && disabled ? { disabled: true } : {}),
  });
  Object.assign(finalProps, switchStateProps);

  // A wrapping label activates its first labelable descendant. Keep the
  // submission checkbox after the interactive host.
  const hiddenInput = name ? (
    <input
      attr:form={formAssociation}
      type="checkbox"
      hidden={!exposed}
      data-askr-switch-input={exposed ? 'required' : undefined}
      role={stand ? 'switch' : undefined}
      aria-hidden={stand ? undefined : 'true'}
      aria-label={stand?.label}
      aria-labelledby={stand?.labelledby}
      aria-describedby={stand?.describedby}
      tabIndex={-1}
      name={name}
      value={value}
      checked={currentChecked}
      onChange={(event) => {
        // A non-labelable host such as a span leaves this input as the
        // label's target. Send the change through the same state owner.
        const input = event.currentTarget as HTMLInputElement;
        checkedState.set(input.checked);
        if (checked !== undefined) input.checked = checked;
      }}
      // The browser focuses the input to report it missing, and shows its
      // message only while the focus stays. So the input answers as the switch
      // until a key is pressed, which the switch then receives.
      // `invalid` comes right before that focus.
      onInvalid={() => {
        host.reported = true;
        setTimeout(() => {
          host.reported = false;
        });
      }}
      onFocus={(event: FocusEvent) => {
        const input = event.currentTarget as HTMLInputElement;
        if (!host.node) return;
        // Focused for anything else, such as a press on its label.
        if (!host.reported) return host.node.focus();
        setFallbackStyleRule(
          input.getRootNode() as Document | ShadowRoot,
          ':where([data-slot="switch"][data-focus-visible])',
          { outline: '2px solid Highlight' },
          nonce
        );
        standIn.set(readStandIn(host.node, input));
        host.watching?.disconnect();
        host.watching = watchFocusKept(input, release);
      }}
      onBlur={release}
      onKeyDown={(event: KeyboardEvent) => {
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
        // Neither the input's own toggle nor an implicit submission.
        if (event.key === ' ' || event.key === 'Enter') event.preventDefault();
        // Before the key acts, so Tab leaves from the switch's place.
        host.node?.focus();
      }}
      required={required}
      disabled={disabled}
    />
  ) : null;

  if (asChild) {
    return (
      <>
        <Slot
          asChild
          {...withDefaultNativeButtonType(children, finalProps, typeProp)}
          children={children}
        />
        {hiddenInput}
      </>
    );
  }

  return (
    <>
      <button type={typeProp ?? 'button'} {...nativeButtonProps(finalProps)}>
        {children}
      </button>
      {hiddenInput}
    </>
  );
}
