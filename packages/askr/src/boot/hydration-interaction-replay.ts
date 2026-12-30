import { awaitsWriter, heldContainers } from '../core/dom/node-hydration';
import { clarifyRenderOverflow } from '../common/render-depth';
import { heldContent } from '../common/portal';
import {
  endComposition,
  isComposing,
  noteComposition,
  noteRepeated,
} from '../common/composition';
import { focusedElement, restoreFocus } from '../core/dom/hydration';
import { reportUncaughtError } from '../common/report-error';

const HYDRATION_INTERACTION_TYPES = [
  'click',
  'dblclick',
  'pointerdown',
  'pointerup',
  'pointercancel',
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
    (target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement && target.type !== 'file')) &&
    // Text being composed is the field's own until the composition ends.
    !isComposing(target)
  ) {
    target.value = controlState.value;
  }
}

interface Caret {
  value: string;
  start: number;
  end: number;
  direction: 'forward' | 'backward' | 'none';
}

/**
 * Where the user has the caret in the text fields interacted with. Hydration
 * and replay write their values, which moves it to the end.
 */
function createCaretKeeper() {
  const carets = new Map<HTMLInputElement | HTMLTextAreaElement, Caret>();

  function put(): void {
    for (const [field, caret] of carets) {
      // Selecting in a field without focus focuses it in some browsers.
      if ((field.getRootNode() as Document).activeElement !== field) continue;
      // Selecting would end a composition.
      if (isComposing(field)) continue;
      const { value } = field;
      // Writing a value leaves the caret at its end. Elsewhere, a handler
      // has put it there.
      if (field.selectionStart !== value.length) continue;
      // Where a handler changed the value, keep what stood after the caret.
      const at = (position: number) => {
        const rest = caret.value.slice(position);
        return value.endsWith(rest)
          ? value.length - rest.length
          : Math.min(position, value.length);
      };
      field.setSelectionRange(at(caret.start), at(caret.end), caret.direction);
    }
    carets.clear();
  }

  return {
    note(target: EventTarget): void {
      if (
        !(target instanceof HTMLTextAreaElement) &&
        !(target instanceof HTMLInputElement)
      ) {
        return;
      }
      const { value, selectionStart, selectionEnd } = target;
      // `email`, `number` and the like have no selection to read.
      if (selectionStart === null) return;
      carets.set(target, {
        value,
        start: selectionStart,
        end: selectionEnd!,
        direction: target.selectionDirection ?? 'none',
      });
    },
    /** Once the updates that the replayed handlers asked for are written. */
    restore(): void {
      if (carets.size) queueMicrotask(put);
    },
  };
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

/** Fields typed into as text. */
const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
]);

/** Fields typed into in segments. */
const DATE_INPUT_TYPES = new Set([
  'date',
  'month',
  'week',
  'time',
  'datetime-local',
]);

const BUTTON_TYPES = new Set(['button', 'submit', 'reset', 'image']);
const TOGGLE_TYPES = new Set(['checkbox', 'radio']);

function isInputOf(target: EventTarget, types: Set<string>): boolean {
  return target instanceof HTMLInputElement && types.has(target.type);
}

function isTextInput(target: EventTarget): boolean {
  return isInputOf(target, TEXT_INPUT_TYPES);
}

/** A field that typing changes. */
function isTypedInput(target: EventTarget): boolean {
  return isTextInput(target) || isInputOf(target, DATE_INPUT_TYPES);
}

/**
 * Whether a key keeps its browser default while handlers are unavailable.
 * Activation and submission are canceled, and performed on replay instead.
 */
function keepsNativeDefault(event: Event, target: EventTarget): boolean {
  if (!(event instanceof KeyboardEvent)) return false;
  // Keys an input method takes are part of the text being composed. Safari
  // reports the one that ends a composition by this key code only.
  if (event.isComposing || event.key === 'Process' || event.keyCode === 229) {
    return true;
  }
  // Shortcuts belong to the browser until a handler can claim them.
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  if (NAVIGATION_KEYS.has(event.key)) return true;
  const textArea =
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable);
  if (!textArea && !isTypedInput(target)) return false;
  if ((target as HTMLInputElement).readOnly) return false;
  if ((target as HTMLInputElement).disabled) return false;
  return (
    event.key.length === 1 ||
    event.key === 'Backspace' ||
    event.key === 'Delete' ||
    (textArea && event.key === 'Enter')
  );
}

function isButton(target: EventTarget): boolean {
  return (
    isInputOf(target, BUTTON_TYPES) ||
    target instanceof HTMLButtonElement ||
    (target instanceof HTMLElement && target.localName === 'summary')
  );
}

function isSubmitButton(
  control: Element
): control is HTMLButtonElement | HTMLInputElement {
  return (
    (control instanceof HTMLButtonElement && control.type === 'submit') ||
    (control instanceof HTMLInputElement &&
      (control.type === 'submit' || control.type === 'image'))
  );
}

/** What Enter does in a form field: click the default button, or submit. */
function submitImplicitly(field: HTMLInputElement): void {
  const form = field.form;
  if (!form) return;
  // `form.elements` leaves out image buttons, which can be the default one.
  const scope = form.getRootNode() as ParentNode;
  const button = Array.from(scope.querySelectorAll('button, input')).find(
    (control): control is HTMLButtonElement | HTMLInputElement =>
      isSubmitButton(control) && control.form === form
  );
  if (button) button.click();
  else if (
    isTextInput(field) &&
    // Date and time fields do not block implicit submission.
    Array.from(form.elements).filter(isTextInput).length === 1
  ) {
    form.requestSubmit();
  }
}

/**
 * The defaults the browser did not perform for canceled key presses: Enter
 * activates on keydown, Space when the key is released.
 */
function createKeyDefaults(root: Element) {
  let release = () => {};

  /** The release may be replayed, or arrive live after the keydown. */
  function pressOnRelease(target: HTMLElement): void {
    release();
    // On the root, after the handlers that may cancel it.
    const onKeyUp = (event: Event) => {
      if ((event as KeyboardEvent).key !== ' ') return;
      release();
      // Moving focus away cancels the press.
      if (event.target !== target || event.defaultPrevented) return;
      // Cancels any press of the browser's own, so there is one.
      event.preventDefault();
      target.click();
    };
    root.addEventListener('keyup', onKeyUp);
    release = () => root.removeEventListener('keyup', onKeyUp);
  }

  return {
    release: () => release(),
    perform(event: Event, target: EventTarget): void {
      const { type, key, ctrlKey, metaKey, altKey } = event as KeyboardEvent;
      const modified = ctrlKey || metaKey || altKey;
      if (type !== 'keydown' || modified || event.defaultPrevented) return;
      if (key === 'Enter') {
        if (isButton(target) || (target as Element).matches?.('a[href]')) {
          (target as HTMLElement).click();
        } else if (
          isTypedInput(target) ||
          isInputOf(target, TOGGLE_TYPES) ||
          (target instanceof HTMLInputElement && target.type === 'range')
        ) {
          submitImplicitly(target as HTMLInputElement);
        }
      } else if (
        key === ' ' &&
        (isButton(target) || isInputOf(target, TOGGLE_TYPES))
      ) {
        pressOnRelease(target as HTMLElement);
      }
    },
  };
}

const INTERACTIVE_CONTENT = 'a[href], button, input, select, textarea, summary';

/**
 * The control a press on a label stands for. Firefox does not forward a
 * replayed click to it once the browser has seen the press itself.
 */
function labeledControl(target: EventTarget): HTMLElement | null {
  const label = (target as Element).closest?.('label');
  const control = label?.control;
  if (!control || control.contains(target as Node)) return null;
  // A press on something interactive inside the label is that thing's own.
  const own = (target as Element).closest(INTERACTIVE_CONTENT);
  return own && label.contains(own) ? null : control;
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
  // Hydration can turn a submit button into a plain one.
  if (submitter && isSubmitButton(submitter)) form.requestSubmit(submitter);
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
  const keyDefaults = createKeyDefaults(root);
  const carets = createCaretKeeper();
  /** Where a Space went down that no boundary could be activated for. */
  let browserPress: EventTarget | null = null;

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

  function findDeferredBoundary(
    target: EventTarget,
    failed?: ReadonlySet<Element>
  ): Element | undefined {
    if (!(target instanceof Node)) {
      return undefined;
    }
    // Portal content kept for a writer in a boundary wakes that boundary. This
    // comes first: nothing inside such content can be activated before that.
    for (let node: Node | null = target; node; node = node.parentNode) {
      const anchor = heldContent.get(node);
      if (anchor) return findDeferredBoundary(anchor, failed);
      // Unnamed content: the boundaries are asked in turn for its writer.
      if (anchor === null) {
        return boundariesAwaitingWriter().find((next) => !failed?.has(next));
      }
    }
    for (const boundary of deferredBoundaries) {
      if (
        boundary.hasAttribute('data-skip-hydrate') &&
        boundary.contains(target)
      ) {
        return failed?.has(boundary) ? undefined : boundary;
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
    root.removeEventListener('compositionstart', captureComposition, true);
  }

  function captureComposition(event: Event): void {
    noteComposition(event.composedPath()[0]!);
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

  /** The boundaries a portal host may learn who wrote its content from. */
  function boundariesAwaitingWriter(): Element[] {
    return [...deferredBoundaries]
      .filter((boundary) => awaitsWriter(root, boundary))
      .sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
      );
  }

  /**
   * Nobody asked for `boundary` to be activated: it is not on screen, and the
   * user has not used it. Returns how to undo a `focus()` that its mounting
   * made, which also scrolled the page there.
   */
  function holdPlace(boundary: Element): () => void {
    const focused = focusedElement(root);
    const scrolled: Array<[Element, number, number]> = [];
    // Its writer's content may show elsewhere, in a host that scrolls.
    for (const from of [boundary.parentElement, ...heldContainers(root)]) {
      for (let el = from; el; el = el.parentElement) {
        scrolled.push([el, el.scrollLeft, el.scrollTop]);
      }
    }
    return () => {
      const taken = focusedElement(root) as HTMLElement | null;
      if (!taken || taken === focused) return;
      taken.blur();
      restoreFocus(focused);
      for (const [el, left, top] of scrolled) {
        if (el.scrollLeft === left && el.scrollTop === top) continue;
        el.scrollTo({ left, top, behavior: 'instant' });
      }
    };
  }

  /**
   * Activate, in document order, what a portal host needs to learn who wrote
   * its content. One that fails stays dormant and the next is asked.
   */
  function activateForWriters(): void {
    for (const boundary of boundariesAwaitingWriter()) {
      if (aborted) return;
      // An activation before this one may have brought the writer.
      if (!awaitsWriter(root, boundary)) continue;
      const unfocus = holdPlace(boundary);
      try {
        if (activateBoundary(boundary)) deferredBoundaries.delete(boundary);
      } catch (error) {
        reportUncaughtError(clarifyRenderOverflow(error));
      }
      unfocus();
    }
    notifyIfDeferredBoundariesDrained();
  }

  /**
   * `immediate`: the original event is still being dispatched. False when no
   * boundary could be activated for it, so the browser's default is to stay.
   */
  function replayInteraction(
    interaction: QueuedHydrationInteraction,
    immediate = false
  ): boolean {
    if (
      aborted ||
      !(interaction.target instanceof Node) ||
      !root.contains(interaction.target)
    ) {
      return true;
    }

    const failed = new Set<Element>();
    // Unnamed portal content may take several boundaries to find its writer.
    for (
      let boundary = findDeferredBoundary(interaction.target);
      boundary;
      boundary = findDeferredBoundary(interaction.target, failed)
    ) {
      // Activation can move streamed portal content, which drops its focus.
      const focused = focusedElement(root);
      try {
        if (!activateBoundary(boundary)) {
          return true;
        }
      } catch {
        failed.add(boundary);
        continue;
      }
      restoreFocus(focused);
      deferredBoundaries.delete(boundary);
      notifyIfDeferredBoundariesDrained();
    }

    // The original event goes on to the browser. A queued one is dispatched
    // below to content without handlers, which does the same. An edit there
    // has nobody to hear it.
    if (failed.size && findDeferredBoundary(interaction.target)) {
      if (immediate) return false;
      if (interaction.controlState) return true;
    }

    // Activating a boundary may replace or retire the original control.
    if (aborted || !root.contains(interaction.target)) {
      releaseIfFinished();
      return true;
    }

    replaying = true;
    try {
      restoreControlState(interaction);
      const { target, event } = interaction;
      if (immediate || !resubmit(event, target)) {
        noteRepeated(event);
        target.dispatchEvent(event);
        if (interaction.canceled) keyDefaults.perform(event, target);
      }
    } catch (error) {
      // One replay that fails must not lose the ones after it.
      reportUncaughtError(error);
    } finally {
      replaying = false;
    }
    releaseIfFinished();
    return true;
  }

  function captureInteraction(event: Event): void {
    if (!active || replaying) {
      return;
    }

    const target = event.target;
    if (!target || isPermanentlySkipped(target)) {
      return;
    }

    // A composition may have begun before anyone listened for its start, and
    // may be dropped without saying that it ended.
    if ((event as InputEvent).isComposing) captureComposition(event);
    else if (event.type === 'input') endComposition(target);
    const boundary = findDeferredBoundary(target);
    if (!hydratingRoot && !boundary) {
      return;
    }
    carets.note(target);
    // Focus moves at once; a replayed Tab would move it a second time.
    if ((event as KeyboardEvent).key === 'Tab') return;

    const isKey = event instanceof KeyboardEvent;
    const isPress = event.type === 'pointerdown' || event.type === 'pointerup';
    const labeled = isPress ? labeledControl(target) : null;
    // Typing may follow at once; the click itself is not heard until replay.
    if (
      labeled &&
      (isTypedInput(labeled) || labeled instanceof HTMLTextAreaElement)
    ) {
      labeled.focus();
    }
    // An activated boundary submits the original event itself.
    const space = isKey && event.key === ' ';
    // The browser presses on release what it saw go down, and by then the
    // click may reach handlers.
    const released = space && event.type === 'keyup' && target === browserPress;
    const keeps =
      released ||
      keepsNativeDefault(event, target) ||
      // Canceling these would keep a click from focusing its target.
      (isPress && !labeled) ||
      (!hydratingRoot && event.type === 'submit');
    const canceled = isKey && !keeps && !event.defaultPrevented;
    // With the root hydrated, this waits to see whether a boundary answers.
    if (!keeps && hydratingRoot) event.preventDefault();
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
    const answered = replayInteraction(interaction, true);
    if (space) {
      browserPress = event.type === 'keydown' && !answered ? target : null;
    }
    carets.restore();
    // An immediately activated boundary can still cancel the native edit.
    if (interaction.event.defaultPrevented || (answered && !keeps)) {
      event.preventDefault();
    }
  }

  const installedTypes: string[] = [];
  try {
    for (const type of HYDRATION_INTERACTION_TYPES) {
      root.addEventListener(type, captureInteraction, true);
      installedTypes.push(type);
    }
    root.addEventListener('compositionstart', captureComposition, true);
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
      activateForWriters();
      const pending = queued.splice(0);
      for (const interaction of pending) {
        replayInteraction(interaction);
      }
      carets.restore();
      releaseIfFinished();
    },
    abort() {
      aborted = true;
      queued.length = 0;
      keyDefaults.release();
      deferredBoundaries.clear();
      onDeferredBoundariesDrained = undefined;
      hydratingRoot = false;
      removeCaptureListeners();
    },
  };
}
