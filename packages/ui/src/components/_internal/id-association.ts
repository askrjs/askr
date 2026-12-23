/**
 * The ID `aria-controls` may name right now, or `undefined` when there is
 * nothing to control. A part that is not registered yet still counts when its
 * element is in the document, which is the case while hydrating server markup.
 */
export function controlledPartId(
  content: Element | null | undefined,
  contentId: string
): string | undefined {
  if (content?.isConnected) return content.id || undefined;
  if (typeof document === 'undefined') return undefined;
  return document.getElementById(contentId) ? contentId : undefined;
}

/** Point an automatic `aria-controls` at the content, or remove it. */
export function syncControlsAssociation(
  trigger: Element | null | undefined,
  content: Element | null | undefined,
  contentId: string,
  automatic: boolean
) {
  if (!trigger || !automatic) return;
  const id = controlledPartId(content, contentId);
  if (id === undefined) trigger.removeAttribute('aria-controls');
  else trigger.setAttribute('aria-controls', id);
}

/** Update an automatically managed ARIA link after its part nodes commit. */
export function syncIdAssociation(
  source: HTMLElement | null,
  target: HTMLElement | null,
  attribute: 'aria-controls' | 'aria-labelledby' | 'aria-describedby',
  automatic: boolean
) {
  if (source && target && automatic) {
    if (target.id) source.setAttribute(attribute, target.id);
    else source.removeAttribute(attribute);
  }
}
