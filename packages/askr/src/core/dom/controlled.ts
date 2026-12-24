/**
 * A form control with a `value` or `checked` prop shows that prop. A handler
 * that refuses or masks a change leaves the state equal to what was rendered,
 * so nothing rerenders; after its handlers the control is written again.
 */

import { holdsState } from '../../common/listener-takeover';
import type { Listener } from './events';
import { hasPendingWork, queueTask } from '../reactive/scheduler';
import { applyFormControlProp } from './prop-value-form';
import type { HostNode } from './tree';

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

interface Tracked {
  node: HostNode;
  read: (key: string) => unknown;
}

/** Controls with an `input` or `change` handler, by element. */
const controls = new WeakMap<Element, Tracked>();
const composing = new WeakSet<Element>();
/** Events that a write is already waiting for. */
const settling = new WeakSet<Event>();
/** The documents and shadow roots whose controls are already heard. */
const heard = new WeakSet<Node>();
/** The `change` handlers askr has put on each element. */
const changeListeners = new WeakMap<Element, Set<Listener>>();

export function isControl(el: Element): boolean {
  const name = el.localName;
  return name === 'input' || name === 'textarea' || name === 'select';
}

export function noteChangeListener(
  el: Element,
  listener: Listener,
  added: boolean
): void {
  const noted = changeListeners.get(el);
  if (!added) noted?.delete(listener);
  else if (noted) noted.add(listener);
  else changeListeners.set(el, new Set([listener]));
}

/** `read` gives the value the renderer last applied for a prop. */
export function trackControl(
  node: HostNode,
  read: (key: string) => unknown
): void {
  watchControls(node.el);
  controls.set(node.el, { node, read });
}

/**
 * Listen for the controls under `node`: at its window, and at its shadow root,
 * since a closed one hides them from the window.
 */
export function watchControls(node: Node): void {
  const document = node.ownerDocument;
  // A frame navigated in place keeps its window object but has a new document.
  if (document?.defaultView) hear(document.defaultView, document);
  const tree = node.getRootNode?.();
  if (tree && 'host' in tree) hear(tree, tree);
}

/** Capturing hears an event before a handler can stop it. */
function hear(target: EventTarget, tree: Node): void {
  if (heard.has(tree)) return;
  target.addEventListener('input', settle, true);
  target.addEventListener('change', settle, true);
  // Bubbling, so that it follows what an `onReset` handler renders.
  target.addEventListener('reset', resetTextareas);
  target.addEventListener(
    'compositionstart',
    (event) => composing.add(origin(event)),
    true
  );
  target.addEventListener(
    'compositionend',
    (event) => {
      const el = origin(event);
      composing.delete(el);
      // Some browsers send one more input event after this one.
      setTimeout(() => {
        if (answers(el, 'input')) write(el);
      });
    },
    true
  );
  heard.add(tree);
}

/**
 * A reset returns a textarea to its content, not to its `value` attribute as
 * it does an input. Bring the content up to date only now: writing it while
 * the user types would cost them the browser's undo.
 */
function resetTextareas(event: Event): void {
  const form = event.target as HTMLFormElement;
  for (const el of Array.from(form.elements ?? [])) {
    const value = el.getAttribute('value');
    if (el.localName === 'textarea' && value !== null) {
      (el as HTMLTextAreaElement).defaultValue = value;
    }
  }
}

/** The element an event is for, inside open shadow roots too. */
function origin(event: Event): Element {
  return (event.composedPath()[0] ?? event.target) as Element;
}

/**
 * Whether this kind of event is the last word on the control. A field whose
 * `change` is handled, by itself or an element around it, keeps what is typed
 * until then, and a timer wrapper such as `debounceEvent` updates the state
 * later. A control without handlers of its own is left alone.
 */
function answers(el: Element, type: string): boolean {
  let own = false;
  for (const listener of controls.get(el)?.node.listeners?.values() ?? []) {
    const { eventName } = listener;
    if (eventName !== 'input' && eventName !== 'change') continue;
    if (holdsState(listener.handler)) return false;
    own = true;
  }
  if (!own) return false;
  let last = 'input';
  for (let at: Element | null = el; at; at = at.parentElement) {
    for (const listener of changeListeners.get(at) ?? []) {
      if (holdsState(listener.handler)) return false;
      last = 'change';
    }
  }
  return type === last;
}

/**
 * A handler's own listener heard `event`. The window or shadow root may not
 * have: a portal or a ref can show the control in a closed shadow root, or in
 * another document, after it was rendered.
 */
export function settleFromListener(event: Event): void {
  // From here on they are heard as anywhere else, composition and reset too.
  watchControls(origin(event));
  settle(event);
}

/** Write the control once everybody listening to the event has had their say. */
function settle(event: Event): void {
  const el = origin(event);
  // `change` does not leave a shadow root, but the `input` before it does.
  if (event.type === 'input') watchControls(el);
  // Writing during composition would break it; `compositionend` follows.
  if ((event as InputEvent).isComposing || !answers(el, event.type)) return;
  if (settling.has(event)) return;
  settling.add(event);
  // A microtask would run between two listeners of the user's own event, so
  // wait at the window, last on the way. The timer covers events that are
  // stopped, or cannot leave a shadow root.
  const view = el.ownerDocument.defaultView;
  const finish = (reached?: Event) => {
    if (reached && reached !== event) return;
    clearTimeout(timer);
    view?.removeEventListener(event.type, finish);
    // The same event object may be dispatched again.
    settling.delete(event);
    // Dispatched from inside a render or a batch, the state is not yet shown.
    if (hasPendingWork()) queueTask(() => write(el));
    else write(el);
  };
  const timer = setTimeout(() => finish());
  view?.addEventListener(event.type, finish);
}

function isAbsent(value: unknown): boolean {
  return value === undefined || value === null || value === false;
}

function write(target: Element): void {
  const el = target as Control;
  // A composition that began since the write was asked for will end too.
  if (!el.isConnected || composing.has(el)) return;
  const { read } = controls.get(el)!;
  const tag = el.localName;
  const { type } = el;
  if (type === 'checkbox' || type === 'radio') {
    const checked = read('checked');
    if (checked === undefined || checked === null) return;
    const input = el as HTMLInputElement;
    const was = input.checked;
    applyFormControlProp(input, 'checked', checked, tag);
    if (type === 'radio' && was && !input.checked) restoreRadioGroup(input);
    return;
  }
  const value = read('value');
  // A half-typed number or date reads as empty; rewriting it would erase it.
  if (isAbsent(value) || type === 'file' || el.validity?.badInput) return;
  if (tag === 'select') applyFormControlProp(el, 'value', value, tag);
  else writeText(el as HTMLInputElement, value, tag);
}

/** Write a text value, leaving the caret where the refused change was made. */
function writeText(el: HTMLInputElement, value: unknown, tag: string): void {
  const typed = el.value;
  // Nothing was refused. Writing anyway would move the field's default value.
  if (typed === String(value)) return;
  // Null for types without a selection, such as `email` and `number`.
  const caret = el.selectionEnd;
  applyFormControlProp(el, 'value', value, tag);
  const shown = el.value;
  if (shown === typed || caret === null) return;
  // Moving the selection of an unfocused field focuses it in some browsers.
  if ((el.getRootNode() as Document).activeElement !== el) return;
  const rest = typed.slice(caret);
  const next = shown.endsWith(rest)
    ? shown.length - rest.length
    : Math.min(caret, shown.length);
  el.setSelectionRange(next, next);
}

/** Refusing a radio unchecks it; check the one the state still selects. */
function restoreRadioGroup(input: HTMLInputElement): void {
  if (!input.name) return;
  const peers = input.form
    ? Array.from(input.form.elements)
    : Array.from((input.getRootNode() as ParentNode).querySelectorAll('input'));
  for (const element of peers) {
    const peer = element as HTMLInputElement;
    if (
      peer.type === 'radio' &&
      peer.name === input.name &&
      peer.form === input.form &&
      peer.hasAttribute('checked')
    ) {
      peer.checked = true;
    }
  }
}
