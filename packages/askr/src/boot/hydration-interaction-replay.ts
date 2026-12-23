const HYDRATION_INTERACTION_TYPES = [
  'click',
  'dblclick',
  'pointerdown',
  'pointerup',
  'keydown',
  'keyup',
  'input',
  'change',
  'submit',
] as const;

type QueuedHydrationInteraction = {
  target: EventTarget;
  event: Event;
  /** A key press whose browser default was canceled, to perform on replay. */
  canceled?: boolean;
  controlState?:
    | { value: string }
    | { checked: boolean }
    | { selected: boolean[] };
};

/** @internal Root-scoped interaction replay used only during hydration. */
export interface HydrationInteractionReplay {
  registerDeferredBoundaries(boundaries: readonly Element[]): void;
  setOnDeferredBoundariesDrained(callback: () => void): void;
  clearDeferredBoundaries(): void;
  complete(): void;
  abort(): void;
}

function cloneInteractionEvent(event: Event): Event {
  const EventConstructor = event.constructor as new (
    type: string,
    init?: Record<string, unknown>
  ) => Event;
  const eventWithDetails = event as Event & Record<string, unknown>;
  const init = {
    bubbles: event.bubbles,
    cancelable: event.cancelable,
    composed: event.composed,
    detail: eventWithDetails.detail,
    view: eventWithDetails.view,
    key: eventWithDetails.key,
    code: eventWithDetails.code,
    location: eventWithDetails.location,
    repeat: eventWithDetails.repeat,
    isComposing: eventWithDetails.isComposing,
    ctrlKey: eventWithDetails.ctrlKey,
    shiftKey: eventWithDetails.shiftKey,
    altKey: eventWithDetails.altKey,
    metaKey: eventWithDetails.metaKey,
    button: eventWithDetails.button,
    buttons: eventWithDetails.buttons,
    clientX: eventWithDetails.clientX,
    clientY: eventWithDetails.clientY,
    screenX: eventWithDetails.screenX,
    screenY: eventWithDetails.screenY,
    pointerId: eventWithDetails.pointerId,
    pointerType: eventWithDetails.pointerType,
    isPrimary: eventWithDetails.isPrimary,
    data: eventWithDetails.data,
    inputType: eventWithDetails.inputType,
    submitter: eventWithDetails.submitter,
  };

  try {
    return new EventConstructor(event.type, init);
  } catch {
    return new Event(event.type, {
      bubbles: event.bubbles,
      cancelable: event.cancelable,
      composed: event.composed,
    });
  }
}

function captureControlState(
  event: Event,
  target: EventTarget
): QueuedHydrationInteraction['controlState'] {
  if (event.type !== 'input' && event.type !== 'change') return undefined;
  if (target instanceof HTMLInputElement) {
    if (target.type === 'checkbox' || target.type === 'radio') {
      return { checked: target.checked };
    }
    // File values cannot be assigned and their FileList cannot be recreated.
    if (target.type !== 'file') return { value: target.value };
  }
  if (target instanceof HTMLTextAreaElement) return { value: target.value };
  if (target instanceof HTMLSelectElement)
    return {
      selected: Array.from(target.options, (option) => option.selected),
    };
  return undefined;
}

function restoreControlState(interaction: QueuedHydrationInteraction): void {
  const { target, controlState } = interaction;
  if (!controlState) return;
  if ('selected' in controlState) {
    if (target instanceof HTMLSelectElement) {
      for (const [index, option] of Array.from(target.options).entries()) {
        option.selected = controlState.selected[index] ?? false;
      }
    }
  } else if ('checked' in controlState) {
    if (
      target instanceof HTMLInputElement &&
      (target.type === 'checkbox' || target.type === 'radio')
    ) {
      target.checked = controlState.checked;
    }
  } else if (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && target.type !== 'file')
  ) {
    target.value = controlState.value;
  }
}

/** Keys whose default moves the caret or the view, or dismisses. */
const NAVIGATION_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Escape',
]);

const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
]);

function isTextInput(target: EventTarget): boolean {
  return (
    target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type)
  );
}

/**
 * Whether a key keeps its browser default while handlers are unavailable.
 * Activation and submission are canceled, and performed on replay instead.
 */
function keepsNativeDefault(event: Event, target: EventTarget): boolean {
  if (!(event instanceof KeyboardEvent)) return false;
  // Keys an input method takes are part of the text being composed.
  if (event.isComposing || event.key === 'Process') return true;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (NAVIGATION_KEYS.has(event.key)) return true;
  const textArea =
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable);
  if (!textArea && !isTextInput(target)) return false;
  if ((target as HTMLInputElement).readOnly) return false;
  if ((target as HTMLInputElement).disabled) return false;
  return (
    event.key.length === 1 ||
    event.key === 'Backspace' ||
    event.key === 'Delete' ||
    (textArea && event.key === 'Enter')
  );
}

const BUTTON_TYPES = new Set(['button', 'submit', 'reset', 'image']);
const TOGGLE_TYPES = new Set(['checkbox', 'radio']);

function isButton(target: EventTarget): boolean {
  return (
    target instanceof HTMLButtonElement ||
    (target instanceof HTMLInputElement && BUTTON_TYPES.has(target.type)) ||
    (target instanceof HTMLElement && target.localName === 'summary')
  );
}

/** What Enter does in a form field: click the default button, or submit. */
function submitImplicitly(field: HTMLInputElement): void {
  const form = field.form;
  if (!form) return;
  const controls = Array.from(form.elements);
  const button = controls.find(
    (control): control is HTMLButtonElement | HTMLInputElement =>
      (control instanceof HTMLButtonElement ||
        control instanceof HTMLInputElement) &&
      (control.type === 'submit' || control.type === 'image')
  );
  if (button) button.click();
  else if (controls.filter(isTextInput).length === 1) form.requestSubmit();
}

/**
 * The default the browser did not perform for a canceled key press: Enter
 * activates on keydown, Space on keyup after a keydown that was let through.
 */
function createKeyDefaults(): (event: Event, target: EventTarget) => void {
  let spaceDown: EventTarget | undefined;
  return (event, target) => {
    const { type, key, ctrlKey, metaKey, altKey } = event as KeyboardEvent;
    const modified = ctrlKey || metaKey || altKey;
    if (modified || event.defaultPrevented) return;
    if (type === 'keydown' && key === 'Enter') {
      if (isButton(target) || (target as Element).matches?.('a[href]')) {
        (target as HTMLElement).click();
      } else if (
        target instanceof HTMLInputElement &&
        (isTextInput(target) || TOGGLE_TYPES.has(target.type))
      ) {
        submitImplicitly(target);
      }
    } else if (type === 'keydown' && key === ' ') {
      spaceDown = target;
    } else if (type === 'keyup' && key === ' ' && spaceDown === target) {
      spaceDown = undefined;
      if (
        isButton(target) ||
        (target instanceof HTMLInputElement && TOGGLE_TYPES.has(target.type))
      ) {
        (target as HTMLElement).click();
      }
    }
  };
}

/** Submit for real: a copy of the event would not send the form. */
function resubmit(event: Event, form: EventTarget): boolean {
  if (event.type !== 'submit' || !(form instanceof HTMLFormElement)) {
    return false;
  }
  const submitter = (event as SubmitEvent).submitter as
    | (HTMLButtonElement | HTMLInputElement)
    | null
    | undefined;
  // A replaced submitter cannot be named to the form; handlers still see it.
  if (submitter && submitter.form !== form) return false;
  if (submitter) form.requestSubmit(submitter);
  else form.requestSubmit();
  return true;
}

/**
 * Capture discrete interactions before hydrated handlers exist, then replay
 * them after the listener transaction commits. Deferred boundaries remain
 * interaction-activatable until they are revealed or the root is cleaned up.
 */
export function beginHydrationInteractionReplay(
  root: Element,
  activateBoundary: (boundary: Element) => boolean,
  permanentSkipSelectors: readonly string[] = []
): HydrationInteractionReplay {
  const queued: QueuedHydrationInteraction[] = [];
  const deferredBoundaries = new Set<Element>();
  let active = true;
  let aborted = false;
  let hydratingRoot = true;
  let replaying = false;
  let hadDeferredBoundaries = false;
  let onDeferredBoundariesDrained: (() => void) | undefined;
  const performKeyDefault = createKeyDefaults();

  function isPermanentlySkipped(target: EventTarget): boolean {
    const element =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    if (!element) {
      return false;
    }
    return permanentSkipSelectors.some((selector) => {
      try {
        return element.closest(selector) !== null;
      } catch {
        return false;
      }
    });
  }

  function findDeferredBoundary(target: EventTarget): Element | undefined {
    if (!(target instanceof Node)) {
      return undefined;
    }
    for (const boundary of deferredBoundaries) {
      if (
        boundary.hasAttribute('data-skip-hydrate') &&
        boundary.contains(target)
      ) {
        return boundary;
      }
    }
    return undefined;
  }

  function removeCaptureListeners(): void {
    if (!active) {
      return;
    }
    active = false;
    for (const type of HYDRATION_INTERACTION_TYPES) {
      root.removeEventListener(type, captureInteraction, true);
    }
  }

  function releaseIfFinished(): void {
    if (!hydratingRoot && deferredBoundaries.size === 0) {
      removeCaptureListeners();
    }
  }

  function notifyIfDeferredBoundariesDrained(): void {
    for (const boundary of deferredBoundaries) {
      if (
        !boundary.hasAttribute('data-skip-hydrate') ||
        !root.contains(boundary)
      ) {
        deferredBoundaries.delete(boundary);
      }
    }
    if (hadDeferredBoundaries && deferredBoundaries.size === 0) {
      onDeferredBoundariesDrained?.();
    }
  }

  /** `immediate`: the original event is still being dispatched. */
  function replayInteraction(
    interaction: QueuedHydrationInteraction,
    immediate = false
  ): void {
    if (
      aborted ||
      !(interaction.target instanceof Node) ||
      !root.contains(interaction.target)
    ) {
      return;
    }

    const boundary = findDeferredBoundary(interaction.target);
    if (boundary) {
      try {
        if (!activateBoundary(boundary)) {
          return;
        }
      } catch {
        return;
      }
      deferredBoundaries.delete(boundary);
      notifyIfDeferredBoundariesDrained();
    }

    // Activating a boundary may replace or retire the original control.
    if (aborted || !root.contains(interaction.target)) {
      releaseIfFinished();
      return;
    }

    replaying = true;
    try {
      restoreControlState(interaction);
      const { target, event } = interaction;
      if (immediate || !resubmit(event, target)) {
        target.dispatchEvent(event);
        if (interaction.canceled) performKeyDefault(event, target);
      }
    } finally {
      replaying = false;
    }
    releaseIfFinished();
  }

  function captureInteraction(event: Event): void {
    if (!active || replaying) {
      return;
    }

    const target = event.target;
    if (!target || isPermanentlySkipped(target)) {
      return;
    }

    const boundary = findDeferredBoundary(target);
    if (!hydratingRoot && !boundary) {
      return;
    }
    // Focus moves at once; a replayed Tab would move it a second time.
    if ((event as KeyboardEvent).key === 'Tab') return;

    const isKey = event instanceof KeyboardEvent;
    // An activated boundary submits the original event itself.
    const keeps =
      keepsNativeDefault(event, target) ||
      (!hydratingRoot && event.type === 'submit');
    const canceled = isKey && !keeps && !event.defaultPrevented;
    if (!keeps) event.preventDefault();
    event.stopImmediatePropagation();
    const interaction = {
      target,
      event: cloneInteractionEvent(event),
      canceled,
      controlState: captureControlState(event, target),
    };

    if (hydratingRoot) {
      queued.push(interaction);
      return;
    }
    replayInteraction(interaction, true);
    // An immediately activated boundary can still cancel the native edit.
    if (interaction.event.defaultPrevented) event.preventDefault();
  }

  const installedTypes: string[] = [];
  try {
    for (const type of HYDRATION_INTERACTION_TYPES) {
      root.addEventListener(type, captureInteraction, true);
      installedTypes.push(type);
    }
  } catch (error) {
    active = false;
    for (const type of installedTypes) {
      root.removeEventListener(type, captureInteraction, true);
    }
    throw error;
  }

  return {
    registerDeferredBoundaries(boundaries) {
      for (const boundary of boundaries) {
        deferredBoundaries.add(boundary);
      }
      hadDeferredBoundaries ||= boundaries.length > 0;
    },
    setOnDeferredBoundariesDrained(callback) {
      onDeferredBoundariesDrained = callback;
    },
    clearDeferredBoundaries() {
      deferredBoundaries.clear();
      releaseIfFinished();
    },
    complete() {
      if (!active || !hydratingRoot) {
        return;
      }
      hydratingRoot = false;
      const pending = queued.splice(0);
      for (const interaction of pending) {
        replayInteraction(interaction);
      }
      releaseIfFinished();
    },
    abort() {
      aborted = true;
      queued.length = 0;
      deferredBoundaries.clear();
      onDeferredBoundariesDrained = undefined;
      hydratingRoot = false;
      removeCaptureListeners();
    },
  };
}
