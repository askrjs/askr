/**
 * What `aria-controls` may name when the trigger renders: the attached content,
 * or else the ID the content has just rendered with. Nothing is looked up in the
 * document, which cannot see into a shadow root.
 */
export function controlledPartId(
  content: Element | null | undefined,
  rendered: { value: string | undefined }
): string | undefined {
  if (!content) return rendered.value;
  return content.isConnected ? content.id || undefined : undefined;
}

/**
 * Follow the content's ref. Refs attach in tree order, so content that is not
 * attached only removes the attribute once it has `detached`.
 */
export function syncControlsAssociation(
  trigger: Element | null | undefined,
  content: Element | null | undefined,
  automatic: boolean,
  detached = false,
  verify?: () => void
) {
  // A trigger that renders again would read the rendered ID once more.
  if (detached && verify) queueMicrotask(verify);
  if (!trigger || !automatic || (!content && !detached)) return;
  if (content?.isConnected && content.id) {
    trigger.setAttribute('aria-controls', content.id);
  } else {
    trigger.removeAttribute('aria-controls');
  }
}

/**
 * Forget the rendered content ID, and drop `aria-controls`, when the content
 * committed no element.
 */
export function dropUnrenderedPart(
  trigger: Element | null | undefined,
  content: Element | null | undefined,
  automatic: boolean,
  rendered: { value: string | undefined }
) {
  const id = rendered.value;
  if (!trigger || content || !id) return;
  // A child that does not pass its ref on may still have rendered the ID.
  const root = trigger.getRootNode() as Partial<Document>;
  if (root.getElementById?.(id) ?? trigger.ownerDocument.getElementById(id)) {
    return;
  }
  rendered.value = undefined;
  if (automatic && trigger.getAttribute('aria-controls') === id) {
    trigger.removeAttribute('aria-controls');
  }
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
