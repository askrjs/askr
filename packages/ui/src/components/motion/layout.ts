import { milliseconds, reduced } from './timing';

const moves = new WeakMap<HTMLElement, Animation>();
export function cancelMove(node: HTMLElement) {
  moves.get(node)?.cancel();
}

export function measure(nodes: Iterable<HTMLElement>) {
  const boxes = new Map<HTMLElement, DOMRect>();
  for (const node of nodes) boxes.set(node, node.getBoundingClientRect());
  return boxes;
}

/** Cancel old translations only after capturing their current visual positions. */
export function move(boxes: Map<HTMLElement, DOMRect>, signal: AbortSignal) {
  if (signal.aborted || !boxes.size) return;
  const nodes = [...boxes.keys()].filter(
    (node) => node.isConnected && !node.inert
  );
  for (const node of boxes.keys()) cancelMove(node);
  const targets = measure(nodes);
  const first = nodes[0];
  if (!first || !first.animate) return;
  const media = reduced(first);
  if (media?.matches) return;
  const style = first.ownerDocument.defaultView!.getComputedStyle(first);
  const duration = milliseconds(style.getPropertyValue('--ak-duration-normal'));
  if (!duration) return;
  const easing = style.getPropertyValue('--ak-ease-move').trim() || 'ease';
  for (const [node, to] of targets) {
    const from = boxes.get(node)!;
    const x = from.left - to.left,
      y = from.top - to.top;
    if (!x && !y) continue;
    const effect = node.animate(
      [
        { transform: 'translate(' + x + 'px,' + y + 'px)' },
        { transform: 'none' },
      ],
      { duration, easing, composite: 'add' }
    );
    moves.set(node, effect);
    const cancel = () => effect.cancel();
    const cleanup = () => {
      if (moves.get(node) === effect) moves.delete(node);
      media?.removeEventListener?.('change', cancel);
      signal.removeEventListener('abort', cancel);
    };
    signal.addEventListener('abort', cancel, { once: true });
    media?.addEventListener?.('change', cancel);
    void effect.finished.then(cleanup, cleanup);
  }
}
