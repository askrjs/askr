/**
 * A handler a component keeps and calls itself is never set on an element, so
 * the renderer cannot pass a debounced or throttled handler's timer to the one
 * that replaces it. Call this when a render commits, with the handler it
 * commits and the one it replaces.
 *
 * The symbol is registered by `@askrjs/askr` (`listener-takeover.ts`).
 */
const TAKE_OVER = Symbol.for('askr.listener.take-over');

type Handler = (event: Event) => void;

export function takeOverHandler(
  next: Handler | undefined,
  previous: Handler | undefined
): void {
  if (!next || !previous || next === previous) return;
  (next as { [TAKE_OVER]?: (previous: Handler) => void })[TAKE_OVER]?.(
    previous
  );
}
