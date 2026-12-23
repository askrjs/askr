/**
 * How a new event listener inherits from the one it replaces. The renderer
 * calls `TAKE_OVER` on a listener as it commits it over another listener of the
 * same event prop on the same element.
 *
 * A listener that holds state names its `KIND`. A composed listener lists its
 * `PARTS`, and only when one of them can take over, so composing ordinary
 * handlers adds nothing.
 *
 * The symbols are registered ones: a wrapper and the composition around it may
 * come from separately bundled entry points.
 */
export const TAKE_OVER = Symbol.for('askr.listener.take-over');
const KIND = Symbol.for('askr.listener.kind');
const PARTS = Symbol.for('askr.listener.parts');

interface Listener {
  (...args: never[]): void;
  [TAKE_OVER]?: (previous: EventListener) => void;
  [KIND]?: string;
  [PARTS]?: readonly [Listener, Listener];
}

export interface TakesOverListener {
  [TAKE_OVER]?: (previous: EventListener) => void;
}

/** Name `listener` as one that holds state of `kind` and can inherit it. */
export function markTakeOver(
  listener: EventListener,
  kind: string,
  takeOver: (previous: EventListener) => void
): void {
  const target = listener as Listener;
  target[KIND] = kind;
  target[TAKE_OVER] = takeOver;
}

/** The listeners of `kind` (or of any kind) that `listener` is made of. */
function holders(
  listener: Listener,
  kind?: string,
  found: Listener[] = []
): Listener[] {
  const parts = listener[PARTS];
  if (parts) {
    holders(parts[0], kind, found);
    holders(parts[1], kind, found);
  } else if (listener[KIND] && (!kind || listener[KIND] === kind)) {
    found.push(listener);
  }
  return found;
}

/** The one listener of `kind` within `previous`; none when two could match. */
export function onlyHolder(
  previous: EventListener,
  kind: string
): EventListener | undefined {
  const found = holders(previous as Listener, kind);
  return found.length === 1
    ? (found[0] as unknown as EventListener)
    : undefined;
}

/**
 * Pair the listeners within `next` with those within `previous`: the only one
 * on each side, else first with first and second with second. A side that is
 * not composed pairs with the other only when exactly one listener matches.
 */
function inherit(next: Listener, previous: Listener): void {
  const parts = next[PARTS];
  if (!parts) {
    next[TAKE_OVER]?.(previous as unknown as EventListener);
    return;
  }
  const before = previous[PARTS];
  if (!before) {
    const kind = previous[KIND];
    if (!kind) return;
    const match = holders(next, kind);
    if (match.length === 1) inherit(match[0]!, previous);
    return;
  }
  const after = holders(next);
  const earlier = holders(previous);
  if (after.length === 1 && earlier.length === 1) {
    inherit(after[0]!, earlier[0]!);
    return;
  }
  inherit(parts[0], before[0]);
  inherit(parts[1], before[1]);
}

/** Let `composed` pass a take-over on to the two listeners it runs. */
export function composeTakeOver(
  composed: object,
  first: object,
  second: object
): void {
  if (!(first as Listener)[TAKE_OVER] && !(second as Listener)[TAKE_OVER]) {
    return;
  }
  const target = composed as Listener;
  target[PARTS] = [first as Listener, second as Listener];
  target[TAKE_OVER] = (previous) => inherit(target, previous as Listener);
}
