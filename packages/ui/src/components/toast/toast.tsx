import { MotionScope, readMotion } from '../motion/scope';
import { motionSurface } from '../motion/lifecycle';
import type { JSX } from '@askrjs/askr/jsx-runtime';
import {
  nativeButtonProps,
  withDefaultNativeButtonType,
} from '../_internal/native-control';
import { nativeRef } from '../_internal/native-ref';
/**
 * Toast is the stacked notification family.
 *
 * Responsibilities:
 * - ToastHost owns the notification registry and default timing.
 * - ToastViewport renders the current stack in declaration order.
 * - Toast declares a notification entry; it does not render DOM by itself.
 *
 * @example
 * ```tsx
 * <ToastHost duration={5000}>
 *   <ToastViewport />
 *   <Toast defaultOpen>
 *     <ToastTitle>Saved</ToastTitle>
 *     <ToastDescription>Changes stored</ToastDescription>
 *     <ToastClose>Dismiss</ToastClose>
 *   </Toast>
 * </ToastHost>
 * ```
 */
import { Presence, Slot } from '@askrjs/askr/foundations/structures';
import { composeRefs, mergeProps } from '@askrjs/askr/foundations/utilities';
import type { Ref } from '@askrjs/askr/foundations/utilities';
import { controllableState } from '@askrjs/askr/foundations/state';
import { pressable } from '@askrjs/askr/foundations/interactions';
import { runCancelablePress } from '../_internal/press';
import { measure, move } from '../motion/layout';
import { state, getSignal } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import { resource } from '@askrjs/askr/resources';
import { resolveCompoundId, resolvePartId } from '../_internal/id';
import { collectJsxElements, isJsxElement } from '../_internal/jsx';
import type {
  ToastActionAsChildProps,
  ToastActionProps,
  ToastCloseAsChildProps,
  ToastCloseProps,
  ToastDescriptionAsChildProps,
  ToastDescriptionProps,
  ToastProps,
  ToastHostProps,
  ToastTitleAsChildProps,
  ToastTitleProps,
  ToastViewportAsChildProps,
  ToastViewportProps,
} from './toast.types';
import {
  ToastHostContext,
  ToastRootContext,
  readToastHostContext,
  readToastRootContext,
  type ToastRegistration,
  type ToastSlot,
  type ToastDeclaration,
  type ToastHostContextValue,
  type ToastRootContextValue,
} from './toast.shared';

function readToastChildRef(children: unknown): Ref<Element> | undefined {
  if (!isJsxElement(children)) return undefined;
  return children.props.ref as Ref<Element> | undefined;
}

function resolveToastSlotRef(
  asChild: boolean | undefined,
  children: unknown,
  ref: Ref<Element> | undefined
): Ref<Element> | undefined {
  if (!asChild) return ref;
  const childRef = readToastChildRef(children);
  if (ref == null && childRef == null) return undefined;
  return composeRefs(ref, childRef);
}

type ToastLifecycleEntry = {
  node: HTMLElement | null;
  timer: ReturnType<typeof setTimeout> | null;
  deadline: number;
  remainingDuration: number;
  pointerInside: boolean;
  focusInside: boolean;
  previousFocused: HTMLElement | null;
  focusWasInside: boolean;
  /** The declarations of its id when it was last asked to close. */
  closing: ToastRegistration[];
  dismiss: () => void;
};

// Which of two `Toast`s sharing an id was mounted later.
let declaredToasts = 0;

function clearToastTimer(entry: ToastLifecycleEntry) {
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
}

function restoreToastFocus(entry: ToastLifecycleEntry) {
  const previousFocused = entry.previousFocused;
  const activeElement = document.activeElement;
  const shouldRestore =
    entry.focusWasInside ||
    (entry.node !== null &&
      activeElement instanceof HTMLElement &&
      entry.node.contains(activeElement));
  entry.previousFocused = null;
  entry.focusWasInside = false;

  if (previousFocused && shouldRestore) {
    previousFocused.focus?.();
  }
}

function ToastRegistrationView(props: {
  key?: string;
  registration: ToastRegistration;
  host: ToastHostContextValue;
}) {
  // Reading here re-renders the row whenever the Toast publishes new props.
  const toastProps = props.registration.content();
  const {
    children,
    open,
    defaultOpen = true,
    onOpenChange,
    duration,
    variant,
    ref,
    ...rest
  } = toastProps;
  const { toastId, declaration, slot } = props.registration;
  const openState = controllableState({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });
  const hasTitle =
    collectJsxElements(children, (element) => element.type === ToastTitle)
      .length > 0;
  const hasDescription =
    collectJsxElements(children, (element) => element.type === ToastDescription)
      .length > 0;
  // A later declaration of this id shows a new row once this one has closed.
  slot.closed = !openState();
  const entryState = state<ToastLifecycleEntry>({
    node: null,
    timer: null,
    deadline: 0,
    remainingDuration: 0,
    pointerInside: false,
    focusInside: false,
    previousFocused: null,
    focusWasInside: false,
    closing: [],
    dismiss: () => {},
  });
  const entry = entryState();
  // An armed timer outlives this render; dismiss through the latest handlers.
  entry.dismiss = () => setOpen(false);
  const resolvedDuration = duration ?? props.host.duration;
  const armTimer = (delay: number) => {
    entry.remainingDuration = Math.max(0, delay);
    if (!Number.isFinite(entry.remainingDuration)) {
      entry.deadline = Number.POSITIVE_INFINITY;
      entry.timer = null;
      return;
    }
    entry.deadline = Date.now() + entry.remainingDuration;
    const timeoutId = setTimeout(() => {
      if (entry.timer === timeoutId) entry.timer = null;
      entry.dismiss();
    }, entry.remainingDuration);
    entry.timer = timeoutId;
  };
  const pauseTimer = () => {
    if (entry.timer === null) return;
    entry.remainingDuration = Math.max(0, entry.deadline - Date.now());
    clearToastTimer(entry);
  };
  const resumeTimer = () => {
    if (
      rootContext.open &&
      entry.timer === null &&
      !entry.pointerInside &&
      !entry.focusInside
    ) {
      armTimer(entry.remainingDuration);
    }
  };
  const setOpen = (nextOpen: boolean) => {
    if (
      !nextOpen &&
      entry.node !== null &&
      document.activeElement instanceof HTMLElement &&
      entry.node.contains(document.activeElement)
    ) {
      entry.focusWasInside = true;
    }
    // A controlled owner may refuse; nothing is dismissed until it has closed.
    if (!nextOpen) entry.closing = [...slot.declarations];
    openState.set(nextOpen);
    if (nextOpen) return;
    // An owner may answer by unmounting the toast. The update it scheduled
    // runs before this microtask.
    declaration.closing = entry.closing;
    queueMicrotask(() => {
      declaration.closing = undefined;
    });
  };
  const setNode = (node: HTMLElement | null) => {
    if (
      node === null &&
      entry.node !== null &&
      document.activeElement instanceof HTMLElement &&
      entry.node.contains(document.activeElement)
    ) {
      entry.focusWasInside = true;
    }
    entry.node = node;
    if (
      node !== null &&
      openState() &&
      entry.timer === null &&
      entry.remainingDuration === 0
    ) {
      armTimer(resolvedDuration);
    }
  };
  const rootContext: ToastRootContextValue = {
    hostId: props.host.hostId,
    toastId,
    open: openState(),
    setOpen,
    titleId: resolvePartId(toastId, 'title'),
    descriptionId: resolvePartId(toastId, 'description'),
    variant,
    hasTitle,
    hasDescription,
    setNode,
  };

  resource(
    ({ signal }) => {
      if (!rootContext.open) {
        return null;
      }

      if (entry.previousFocused === null) {
        entry.previousFocused =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      }

      clearToastTimer(entry);

      entry.remainingDuration = resolvedDuration;
      // A duration change re-runs this while the toast may be hovered or
      // focused; stay paused and let resumeTimer arm the new duration.
      if (!entry.pointerInside && !entry.focusInside) {
        armTimer(resolvedDuration);
      }
      signal.addEventListener(
        'abort',
        () => {
          clearToastTimer(entry);
        },
        { once: true }
      );

      return null;
    },
    [toastId, declaration.order, rootContext.open, resolvedDuration]
  );

  resource(() => {
    if (rootContext.open) {
      return null;
    }

    // What the visitor or the timer closed does not come back from behind a
    // later `Toast` of the same id.
    for (const { declaration } of entry.closing) declaration.dismissed = true;
    entry.closing = [];
    clearToastTimer(entry);
    // A removed node may never receive pointerleave or focusout.
    entry.pointerInside = false;
    entry.focusInside = false;
    restoreToastFocus(entry);
    return null;
  }, [toastId, rootContext.open]);

  resource(
    ({ signal }) => {
      signal.addEventListener(
        'abort',
        () => {
          clearToastTimer(entry);
          restoreToastFocus(entry);
          entry.node = null;
        },
        { once: true }
      );

      return null;
    },
    [toastId]
  );

  const signal = getSignal();
  const motion = motionSurface(rootContext.open, false, () => {
    const viewport = entry.node?.parentElement;
    if (!viewport) return;
    const boxes = measure(
      viewport.querySelectorAll<HTMLElement>(':scope > [data-slot="toast"]')
    );
    queueMicrotask(() => move(boxes, signal));
  });
  const finalProps = mergeProps(rest, {
    ref: composeRefs(
      ref as
        | ((value: HTMLElement | null) => void)
        | { current: HTMLElement | null }
        | null
        | undefined,
      rootContext.setNode
    ),
    id: toastId,
    role: 'status',
    'aria-live': 'polite',
    'aria-labelledby': rootContext.hasTitle ? rootContext.titleId : undefined,
    'aria-describedby': rootContext.hasDescription
      ? rootContext.descriptionId
      : undefined,
    'data-slot': 'toast',
    'data-state': rootContext.open ? 'open' : 'closed',
    'data-toast': 'true',
    'data-variant': variant && variant !== 'default' ? variant : undefined,
    onFocusIn: (event: FocusEvent) => {
      entry.focusInside = true;
      pauseTimer();
      const previousFocused = event.relatedTarget;
      if (
        previousFocused instanceof HTMLElement &&
        entry.node !== null &&
        !entry.node.contains(previousFocused)
      ) {
        entry.previousFocused = previousFocused;
      }
    },
    onFocusOut: (event: FocusEvent) => {
      const nextFocused = event.relatedTarget;
      if (
        !(nextFocused instanceof Node) ||
        !entry.node?.contains(nextFocused)
      ) {
        entry.focusInside = false;
        resumeTimer();
      }
    },
    onPointerEnter: () => {
      entry.pointerInside = true;
      pauseTimer();
    },
    onPointerLeave: () => {
      entry.pointerInside = false;
      resumeTimer();
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        rootContext.setOpen(false);
      }
    },
  });
  motion.bind(finalProps);

  return (
    <ToastRootContext value={rootContext}>
      <Presence present={motion.mounted}>
        <div {...finalProps}>{children}</div>
      </Presence>
    </ToastRootContext>
  );
}

/**
 * ToastHost owns the registry of active toast entries and the default
 * display duration for the family.
 */
export function ToastHost(props: ToastHostProps) {
  const { children, duration = 5000, id, ref, ...rest } = props;
  const generatedHostId = state(resolveCompoundId('toast-host', id, children));
  const hostId =
    id === undefined
      ? generatedHostId()
      : resolveCompoundId('toast-host', id, children);
  const toastRegistrationsState = state<ToastRegistration[]>([]);
  // Each row rendered between two registrations is one more pass over the
  // viewport, and the scheduler stops at 50. Collect one update's toasts first.
  const pendingToasts = state(new Map<string, ToastRegistration>())();
  // Every mounted `Toast` of each id, the one shown last.
  const slots = state(new Map<string, ToastSlot>())();
  const listPendingToasts = () => {
    const current = toastRegistrationsState();
    const next = new Map(current.map((entry) => [entry.toastId, entry]));
    for (const [toastId, registration] of pendingToasts) {
      next.set(toastId, registration);
    }
    pendingToasts.clear();
    const registrations = [...next.values()];
    if (
      registrations.length !== current.length ||
      registrations.some((entry, index) => entry !== current[index])
    ) {
      toastRegistrationsState.set(registrations);
    }
  };
  const queueToast = (registration: ToastRegistration) => {
    if (pendingToasts.size === 0) queueMicrotask(listPendingToasts);
    pendingToasts.set(registration.toastId, registration);
  };
  // The `Toast` mounted last has the row. A dismissed one gets no new row.
  const rowOwner = (slot: ToastSlot) => {
    let owner: ToastRegistration | undefined;
    for (const entry of slot.declarations) {
      const { controlled, dismissed, order } = entry.declaration;
      if (dismissed && !controlled && slot.shown !== entry.declaration) {
        continue;
      }
      if (!owner || order > owner.declaration.order) owner = entry;
    }
    return owner;
  };
  const showToast = (registration: ToastRegistration) => {
    const { slot, toastId } = registration;
    slot.shown = registration.declaration;
    registration.rowKey = `${toastId}:${slot.row}`;
    queueToast(registration);
  };
  const registerToast = (registration: ToastRegistration) => {
    const { toastId, declaration } = registration;
    let slot = slots.get(toastId);
    if (!slot) {
      slot = {
        declarations: [],
        latest: declaration.order,
        row: 0,
        closed: false,
      };
      slots.set(toastId, slot);
    }
    // Showing an id again after its toast closed starts a new row, open and
    // timed like any new toast. An open one is updated in place.
    if (declaration.order > slot.latest) {
      slot.latest = declaration.order;
      if (slot.closed) {
        slot.row += 1;
        slot.closed = false;
      }
    }
    slot.declarations = slot.declarations.filter(
      (entry) => entry !== registration
    );
    slot.declarations.push(registration);
    registration.slot = slot;
    if (rowOwner(slot) === registration) showToast(registration);
  };
  const unregisterToast = (
    toastId: string,
    registration: ToastRegistration
  ) => {
    const { slot } = registration;
    for (const { declaration } of registration.declaration.closing ?? []) {
      declaration.dismissed = true;
    }
    slot.declarations = slot.declarations.filter(
      (entry) => entry !== registration
    );
    if (pendingToasts.get(toastId) === registration) {
      pendingToasts.delete(toastId);
    }
    queueMicrotask(() => {
      // Declared again in the same update: listing it replaces the old entry
      // in its place.
      if (pendingToasts.has(toastId)) return;

      // A `Toast` behind another one leaves the row alone.
      if (slot.shown !== registration.declaration) {
        if (slot.declarations.length === 0) slots.delete(toastId);
        return;
      }

      slot.shown = undefined;
      const next = rowOwner(slot);
      if (next) {
        showToast(next);
        return;
      }

      if (slot.declarations.length === 0) slots.delete(toastId);
      toastRegistrationsState.set(
        toastRegistrationsState().filter((entry) => entry.toastId !== toastId)
      );
    });
  };
  // A fresh value every render: the scope provider only re-renders consumers
  // when its value changes identity, so mutating one cached object in place
  // would leave open toasts timed with the previous `duration`.
  // The host must not read the registrations here. That would re-render its
  // whole subtree on each change, including the components that declare toasts,
  // which then publish new children and handlers, without end.
  const hostContext: ToastHostContextValue = {
    hostId,
    duration,
    getToasts: toastRegistrationsState,
    registerToast,
    unregisterToast,
  };
  const finalProps = mergeProps(rest, {
    ref,
    'data-slot': 'toast-host',
    'data-toast-host': 'true',
  });

  return (
    <ToastHostContext value={hostContext}>
      <div {...finalProps}>{children}</div>
    </ToastHostContext>
  );
}

/**
 * ToastViewport renders the live toast stack and the notification region.
 */
export function ToastViewport(props: ToastViewportProps): JSX.Element;
/**
 * Renders the `toast-viewport` part of `toast` with `role="region"`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function ToastViewport(props: ToastViewportAsChildProps): JSX.Element;
export function ToastViewport(
  props: ToastViewportProps | ToastViewportAsChildProps
) {
  const { asChild, children, ref, ...rest } = props;
  const host = readToastHostContext();
  const toasts = (
    <For each={host.getToasts} by={(registration) => registration.rowKey}>
      {(registration) => (
        <MotionScope motion={registration.motion}>
          <ToastRegistrationView
            key={registration.rowKey}
            registration={registration}
            host={host}
          />
        </MotionScope>
      )}
    </For>
  );
  const finalProps = mergeProps(rest, {
    ref: resolveToastSlotRef(
      asChild,
      children,
      ref as Ref<Element> | undefined
    ),
    role: 'region',
    'aria-label': 'Notifications',
    'data-slot': 'toast-viewport',
    'data-toast-viewport': 'true',
  });

  if (asChild) {
    if (!isJsxElement(children)) {
      throw new Error(
        'ToastViewport asChild requires a single JSX element host'
      );
    }
    return (
      <Slot
        asChild
        {...finalProps}
        children={{
          ...children,
          props: {
            ...children.props,
            children: (
              <>
                {toasts}
                {children.props?.children}
              </>
            ),
          },
        }}
      />
    );
  }

  return (
    <div {...finalProps} ref={nativeRef<HTMLDivElement>(props)}>
      {toasts}
      {children}
    </div>
  );
}

/**
 * Toast registers a notification entry with the host and returns no DOM on
 * its own.
 */
export function Toast(props: ToastProps): JSX.Element | null {
  const host = readToastHostContext();
  const toastId = resolveCompoundId('toast', props.id, props.children);
  const motion = readMotion();
  const declaration = state<ToastDeclaration>({
    order: 0,
    controlled: false,
    dismissed: false,
  })();
  if (declaration.order === 0) declaration.order = ++declaredToasts;
  declaration.controlled = props.open !== undefined;
  // What the viewport renders. Changing it re-renders only this toast's row.
  const content = state<ToastProps>(props);
  const registered = state<{ current: ToastRegistration | null }>({
    current: null,
  })();

  // Membership in the host depends on where and under which id the toast is
  // declared, never on the identity of its children or handlers.
  resource(
    ({ signal }) => {
      const registration: ToastRegistration = {
        motion,
        toastId,
        content,
        declaration,
        // The host fills these in.
        slot: null!,
        rowKey: '',
      };
      registered.current = registration;
      host.registerToast(registration);

      signal.addEventListener(
        'abort',
        () => {
          host.unregisterToast(toastId, registration);
        },
        { once: true }
      );

      return null;
    },
    [host.hostId, motion, toastId]
  );

  resource(() => {
    // Reading it here keeps Askr from reporting it unused without a viewport.
    if (content() !== props) content.set(props);
    // Toasts sharing an id share one row, which the last one mounted has.
    if (registered.current) host.registerToast(registered.current);
    return null;
  }, Object.entries(props).flat());

  return null;
}

/**
 * ToastTitle marks the accessible title slot for a toast entry.
 */
export function ToastTitle(props: ToastTitleProps): JSX.Element;
/**
 * Renders the `toast-title` part of `toast`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function ToastTitle(props: ToastTitleAsChildProps): JSX.Element;
export function ToastTitle(props: ToastTitleProps | ToastTitleAsChildProps) {
  const { asChild, children, ref, ...rest } = props;
  const root = readToastRootContext();
  const finalProps = mergeProps(rest, {
    ref: resolveToastSlotRef(
      asChild,
      children,
      ref as Ref<Element> | undefined
    ),
    id: root.titleId,
    'data-slot': 'toast-title',
    'data-toast-title': 'true',
  });

  if (asChild) {
    return <Slot asChild {...finalProps} children={children} />;
  }

  return (
    <div {...finalProps} ref={nativeRef<HTMLDivElement>(props)}>
      {children}
    </div>
  );
}

/**
 * ToastDescription marks the accessible description slot for a toast entry.
 */
export function ToastDescription(props: ToastDescriptionProps): JSX.Element;
/**
 * Renders the `toast-description` part of `toast`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function ToastDescription(
  props: ToastDescriptionAsChildProps
): JSX.Element;
export function ToastDescription(
  props: ToastDescriptionProps | ToastDescriptionAsChildProps
) {
  const { asChild, children, ref, ...rest } = props;
  const root = readToastRootContext();
  const finalProps = mergeProps(rest, {
    ref: resolveToastSlotRef(
      asChild,
      children,
      ref as Ref<Element> | undefined
    ),
    id: root.descriptionId,
    'data-slot': 'toast-description',
    'data-toast-description': 'true',
  });

  if (asChild) {
    return <Slot asChild {...finalProps} children={children} />;
  }

  return (
    <div {...finalProps} ref={nativeRef<HTMLDivElement>(props)}>
      {children}
    </div>
  );
}

/**
 * ToastAction closes the toast after handling a user-triggered action.
 */
export function ToastAction(props: ToastActionProps): JSX.Element;
/**
 * Renders the `toast-action` part of `toast`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function ToastAction(props: ToastActionAsChildProps): JSX.Element;
export function ToastAction(props: ToastActionProps | ToastActionAsChildProps) {
  const {
    asChild,
    children,
    disabled = false,
    onPress,
    ref,
    type: typeProp,
    ...rest
  } = props;
  const root = readToastRootContext();
  const interactionProps = pressable({
    disabled,
    onPress: (event) => {
      runCancelablePress(event, onPress, () => {
        root.setOpen(false);
      });
    },
    isNativeButton: !asChild,
  });
  const finalProps = mergeProps(rest, {
    ...interactionProps,
    ref: resolveToastSlotRef(
      asChild,
      children,
      ref as Ref<Element> | undefined
    ),
    'data-slot': 'toast-action',
    'data-disabled': disabled ? 'true' : undefined,
    'data-toast-action': 'true',
  });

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
    <button
      type={typeProp ?? 'button'}
      {...nativeButtonProps(finalProps)}
      ref={nativeRef<HTMLButtonElement>(props)}
    >
      {children}
    </button>
  );
}

/**
 * ToastClose is the dedicated dismiss control for a toast entry.
 */
export function ToastClose(props: ToastCloseProps): JSX.Element;
/**
 * Renders the `toast-close` part of `toast`.
 *
 * Supports polymorphic rendering via `asChild`.
 */
export function ToastClose(props: ToastCloseAsChildProps): JSX.Element;
export function ToastClose(props: ToastCloseProps | ToastCloseAsChildProps) {
  const {
    asChild,
    children,
    disabled = false,
    onPress,
    ref,
    type: typeProp,
    ...rest
  } = props;
  const root = readToastRootContext();
  const interactionProps = pressable({
    disabled,
    onPress: (event) => {
      runCancelablePress(event, onPress, () => {
        root.setOpen(false);
      });
    },
    isNativeButton: !asChild,
  });
  const finalProps = mergeProps(rest, {
    ...interactionProps,
    ref: resolveToastSlotRef(
      asChild,
      children,
      ref as Ref<Element> | undefined
    ),
    'data-slot': 'toast-close',
    'data-disabled': disabled ? 'true' : undefined,
    'data-toast-close': 'true',
  });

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
    <button
      type={typeProp ?? 'button'}
      {...nativeButtonProps(finalProps)}
      ref={nativeRef<HTMLButtonElement>(props)}
    >
      {children ?? 'Close'}
    </button>
  );
}
