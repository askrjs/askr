/**
 * Fields in a composition of an input method that began while their handlers
 * were not attached. Writing one would end the composition and leave the text
 * composed so far in it.
 */
const composing = new WeakSet<EventTarget>();

export function noteComposition(field: EventTarget): void {
  if (composing.has(field)) return;
  composing.add(field);
  // On the field, which outlasts the listeners that noted it.
  field.addEventListener('compositionend', () => composing.delete(field), {
    once: true,
  });
}

export function isComposing(field: EventTarget): boolean {
  return composing.has(field);
}
