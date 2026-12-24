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

/** Whether two listeners are composed alike at every depth. */
function sameShape(a: Listener, b: Listener): boolean {
  const x = a[PARTS];
  const y = b[PARTS];
  if (!x || !y) return !x && !y;
  return sameShape(x[0], y[0]) && sameShape(x[1], y[1]);
}

/**
 * Pair the listeners within `next` with those within `previous`. Composed
 * alike, they pair by position. Otherwise a listener pairs only when each side
 * holds exactly one of its kind: a lost take-over is safe, a wrong one is not.
 */
function inherit(next: Listener, previous: Listener): void {
  if (sameShape(next, previous)) {
    const parts = next[PARTS];
    if (parts) {
      inherit(parts[0], previous[PARTS]![0]);
      inherit(parts[1], previous[PARTS]![1]);
    } else {
      next[TAKE_OVER]?.(previous as unknown as EventListener);
    }
    return;
  }
  for (const holder of holders(next)) {
    const kind = holder[KIND]!;
    const earlier = holders(previous, kind);
    if (holders(next, kind).length === 1 && earlier.length === 1) {
      holder[TAKE_OVER]?.(earlier[0] as unknown as EventListener);
    }
  }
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

/** Whether `listener` is, or runs, one that holds state, such as a timer. */
export function holdsState(listener: EventListener): boolean {
  return holders(listener as Listener).length > 0;
}
