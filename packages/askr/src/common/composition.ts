/**
 * Fields in a composition of an input method that began while their handlers
 * were not attached. Writing one would end the composition and leave the text
 * composed so far in it. Each is true once a new value was held back.
 */
const composing = new WeakMap<EventTarget, boolean>();
/** Input events that repeat what was typed earlier. */
const repeated = new WeakSet<Event>();
const ENDS = ['compositionend', 'focusout', 'input'];

export function noteComposition(field: EventTarget): void {
  if (composing.has(field)) return;
  composing.set(field, false);
  // On the field, which outlasts the listeners that noted it.
  for (const type of ENDS) field.addEventListener(type, hear);
}

export function noteRepeated(event: Event): void {
  repeated.add(event);
}

/**
 * The composition in `field` is over: it said so, or lost the focus or took
 * ordinary input, as when the browser drops one without saying.
 */
export function endComposition(field: EventTarget): void {
  const held = composing.get(field);
  if (held === undefined) return;
  composing.delete(field);
  for (const type of ENDS) field.removeEventListener(type, hear);
  // After the handlers of the last input, and what they render.
  if (held) setTimeout(() => show(field as HTMLInputElement));
}

export function isComposing(field: EventTarget): boolean {
  return composing.has(field);
}

/** Whether to leave `field` alone; `changed` when its value is a new one. */
export function holdsWrite(field: EventTarget, changed: boolean): boolean {
  if (!composing.has(field)) return false;
  if (changed) composing.set(field, true);
  return true;
}

function hear(event: Event): void {
  const { isComposing: more } = event as InputEvent;
  if (event.type === 'input' && (more || repeated.has(event))) return;
  endComposition(event.currentTarget!);
}

/** Show the value rendered last, which the attribute holds. */
function show(field: HTMLInputElement): void {
  const value = field.getAttribute('value');
  if (composing.has(field) || value === null || field.value === value) return;
  field.value = value;
}
