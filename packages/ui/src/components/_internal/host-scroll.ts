import type { JSXElement } from '@askrjs/askr/foundations/structures';
import { composeHandlers } from '@askrjs/askr/foundations/utilities';

type ScrollHandler = (event: Event) => void;

function noop(): void {}

/**
 * An `asChild` host whose `onScroll` runs the child's own handler, then the
 * component's. The no-ops give each a fixed slot, so that neither takes over
 * the other's debounce or throttle timer.
 */
export function withHostScroll(
  host: JSXElement,
  onScroll: ScrollHandler | undefined
): JSXElement {
  const own = (host.props as { onScroll?: ScrollHandler }).onScroll;
  if (!own && !onScroll) return host;
  return {
    ...host,
    props: {
      ...host.props,
      onScroll: composeHandlers<[Event]>(own ?? noop, onScroll ?? noop, {
        checkDefaultPrevented: false,
      }),
    },
  };
}
