/**
 * Public reactive primitives: state(), derive(), selector().
 */

import {
  claimHook,
  getCurrentInstance,
  requireInstance,
  type ComponentInstance,
} from '../component/instance';
import {
  Computation,
  Signal,
  getTrackingComputation,
  isTracking,
  notifySource,
  trackSource,
  type Source,
  isDerivedRunActive,
  untrack,
} from '../reactive/graph';
import {
  effectScheduler,
  getFlushVersion,
  isFlushing,
  queueTask,
} from '../reactive/scheduler';
import { isRendering } from '../component/render-state';
import { markReadable } from '../reactive/readable';
import { isSnapshotSource } from './snapshot';
import { isProductionEnvironment } from '../../common/env';
import { logger } from '../../common/logger';
import { recordUndo } from '../component/journal';
import { runWithOwner } from '../reactive/owner';

export interface State<T> {
  (): T;
  set(...args: StateSetterArgs<T>): void;
  [Symbol.iterator](): IterableIterator<StateTuple<T>[number]>;
}

export interface ReactiveOptions<T> {
  /** Decides whether a new value equals the current one; default `Object.is`. */
  equals?: (a: T, b: T) => boolean;
  /** Debug name used in diagnostics (loop-guard and circular-dependency errors). */
  name?: string;
}

type StateUpdater<T> = (prev: T) => T;

type StateSetterArgs<T> = [Extract<T, (...args: any[]) => unknown>] extends [
  never,
]
  ? [value: T] | [updater: StateUpdater<T>]
  : [updater: StateUpdater<T>];

export type StateSetter<T> = (...args: StateSetterArgs<T>) => void;
export type StateTuple<T> = [get: State<T>, set: StateSetter<T>] & State<T>;

/** A derived computation is running: writes would loop. */
function isDerivedComputationActive(): boolean {
  if (isDerivedRunActive()) return true;
  const running = getTrackingComputation();
  return running !== null && running._derived;
}

/** Reject a write made while a component render or function child runs. */
export function guardRenderWrite(label: string): void {
  if (isRendering() && !isDerivedComputationActive()) {
    throw new Error(
      `[Askr] ${label} cannot be called during component render. ` +
        'A write during render would schedule another render of the same component and could loop forever. ' +
        'Move state updates to event handlers or use conditional rendering instead.'
    );
  }
}

/** Reject a write made from inside a derive() or selector() computation. */
export function guardDerivedWrite(label: string): void {
  if (isDerivedComputationActive()) {
    throw new Error(
      `[Askr] ${label} cannot be called inside a derive() or selector() computation. ` +
        'Derived computations must be pure; a write from one can re-trigger it in an update loop. ' +
        'Move the state update to an event handler.'
    );
  }
}

/** Create a callable state cell backed by `signal`. */
export function createStateCell<T>(
  signal: Signal<T>,
  trackReads = false
): StateTuple<T> {
  const read = (
    trackReads
      ? () => {
          read._everRead = true;
          return signal.read();
        }
      : () => signal.read()
  ) as State<T> & {
    _signal: Signal<T>;
    _everRead?: boolean;
  };
  read._signal = signal;
  const set = (valueOrUpdater: T | ((prev: T) => T)): void => {
    guardRenderWrite('state.set()');
    const next =
      typeof valueOrUpdater === 'function'
        ? (valueOrUpdater as (prev: T) => T)(signal.peek())
        : valueOrUpdater;
    if (untrack(() => signal._equals(signal.peek(), next))) return;
    guardDerivedWrite('state.set()');
    signal.write(next, true);
  };
  markReadable(read);
  read.set = set as State<T>['set'];
  return makeDestructurable(read) as unknown as StateTuple<T>;
}

/** The one iterator every destructurable state shares: `[getter, setter]`. */
function destructureState(this: { set: unknown }): Iterator<unknown> {
  return [this, this.set][Symbol.iterator]();
}

/** Let a getter with a `set` method destructure into `[getter, setter]`. */
export function makeDestructurable<T extends { set: unknown }>(read: T): T {
  (read as unknown as { [Symbol.iterator]: () => Iterator<unknown> })[
    Symbol.iterator
  ] = destructureState;
  return read;
}

export function state<T>(
  initialValue: T,
  options?: ReactiveOptions<T>
): StateTuple<T> {
  const instance = requireInstance('state()');
  const index = claimHook(instance, 'state');
  const existing = instance.hooks[index] as StateTuple<T> | undefined;
  if (existing) return existing;
  const development = !isProductionEnvironment();
  const signal = new Signal(initialValue, options?.equals ?? Object.is);
  if (options?.name) signal.name = options.name;
  const cell = createStateCell(signal, development);
  instance.hooks[index] = cell;
  if (development) warnUnusedStateOnUnmount(instance);
  return cell;
}

const unusedStateChecks = new WeakSet<ComponentInstance>();

/**
 * Warn, when a committed component unmounts, about state it never read. A
 * branch that has not rendered is no evidence that its state is unused, so
 * the check waits for the end of the component's lifetime.
 */
function warnUnusedStateOnUnmount(instance: ComponentInstance): void {
  if (unusedStateChecks.has(instance)) return;
  unusedStateChecks.add(instance);
  instance.onCleanup(() => {
    if (!instance.mounted) return;
    const name = instance.displayName || '<anonymous>';
    for (let index = 0; index < instance.hookKinds.length; index++) {
      if (instance.hookKinds[index] !== 'state') continue;
      const cell = instance.hooks[index] as {
        _everRead?: boolean;
        _signal?: Signal<unknown>;
      };
      if (cell._everRead) continue;
      const stateName = cell._signal?.name;
      logger.warn(
        `[askr] Unused state variable detected in ${name} at index ${index}${stateName ? ` ("${stateName}")` : ''}. State should be read during render or removed.`
      );
    }
  });
}

// ---------------------------------------------------------------------------
// derive()

export interface Derived<T> {
  (): T;
}

type SnapshotSource<T> = {
  value: T | null;
  pending?: boolean;
  error?: Error | null;
};

interface DeriveSlot {
  computation: Computation<unknown>;
  read: Derived<unknown>;
  setCompute(fn: () => unknown): void;
}

const MAX_DERIVED_RUNS = 50;

/** `derive()` or `derive("name")`, for error messages. */
function labelOf(kind: string, name: string | undefined): string {
  return name ? `${kind}(${JSON.stringify(name)})` : `${kind}()`;
}

function mapped<TIn, TOut>(
  source: SnapshotSource<TIn> | TIn | (() => TIn),
  map: (value: TIn) => TOut
): () => TOut | null {
  return () => {
    let value: TIn;
    if (typeof source === 'function') {
      value = (source as () => TIn)();
    } else if (isSnapshotSource(source)) {
      const snapshot = source as unknown as SnapshotSource<TIn>;
      if (snapshot.pending) return null;
      value = snapshot.value as TIn;
    } else {
      value = source as TIn;
    }
    if (value == null) return null;
    return map(value);
  };
}

export function derive<TOut>(
  fn: () => TOut,
  options?: ReactiveOptions<TOut>
): Derived<TOut>;
export function derive<TIn, TOut>(
  source: SnapshotSource<TIn> | TIn | (() => TIn),
  map: (value: TIn) => TOut,
  options?: ReactiveOptions<TOut | null>
): Derived<TOut | null>;
export function derive<TIn, TOut>(
  source: SnapshotSource<TIn> | TIn | (() => TIn),
  mapOrOptions?: ((value: TIn) => TOut) | ReactiveOptions<unknown>,
  maybeOptions?: ReactiveOptions<unknown>
): Derived<unknown> {
  const instance = requireInstance('derive()');
  const index = claimHook(instance, 'derive');
  const map = typeof mapOrOptions === 'function' ? mapOrOptions : undefined;
  const options = map
    ? maybeOptions
    : (mapOrOptions as ReactiveOptions<unknown>);
  const compute =
    map === undefined ? (source as () => unknown) : mapped(source, map);
  let slot = instance.hooks[index] as DeriveSlot | undefined;
  if (!slot) {
    slot = createDerived(
      instance,
      compute,
      labelOf('derive', options?.name),
      options?.equals,
      options?.name
    );
    instance.hooks[index] = slot;
  } else {
    // A new render may capture new locals; the next read recomputes.
    slot.setCompute(compute);
  }
  return slot.read;
}

function createDerived(
  owner: ComponentInstance | null,
  compute: () => unknown,
  label: string,
  equals?: (a: unknown, b: unknown) => boolean,
  name?: string
): DeriveSlot {
  let current = compute;
  let runs = 0;
  let runsFlush = -1;
  const computation = new Computation<unknown>(
    owner,
    () => {
      // A derive that keeps invalidating itself re-runs repeatedly inside
      // one flush. Reads between flushes (a handler writing and reading in a
      // loop) are ordinary work and are not counted.
      if (isFlushing()) {
        const flush = getFlushVersion();
        if (flush !== runsFlush) {
          runsFlush = flush;
          runs = 0;
        }
        if (++runs > MAX_DERIVED_RUNS) {
          throw new Error(`[Askr] ${label} exceeded ${MAX_DERIVED_RUNS} runs`);
        }
      }
      // Scopes are read from where the value was derived, also when a
      // binding or a later flush is what recomputes it.
      return runWithOwner(owner, current);
    },
    null,
    equals ?? Object.is
  );
  computation._derived = true;
  if (name) computation.name = name;
  return {
    computation,
    read: markReadable((() => {
      if (computation.disposed) {
        throw new Error(`${label} owner has been disposed`);
      }
      if (computation._running) {
        throw new Error(`${label} cannot read itself recursively`);
      }
      return computation.read();
    }) as Derived<unknown>),
    setCompute(fn) {
      if (fn === current) return;
      const previous = current;
      const sources = new Set(computation._sources ?? []);
      recordUndo(() => {
        current = previous;
        computation.restoreSources(sources);
        // Recompute on a read or later source change without immediately
        // retrying the owner whose rejected render may have just failed.
        computation.deferRetry();
      });
      current = fn;
      computation.invalidate();
    },
  };
}

// ---------------------------------------------------------------------------
// selector()

export interface Selector<T> {
  (candidate: T): boolean;
}

type SelectorEquals<T> = (a: T, b: T) => boolean;

export interface SelectorOptions<T> {
  equals?: SelectorEquals<T>;
  /** Debug name used in diagnostics. */
  name?: string;
}

interface CandidateSource extends Source {
  candidate: unknown;
}

interface SelectorSlot<T> {
  predicate: Selector<T>;
  setSource(source: () => T, equals: SelectorEquals<T>): void;
}

export function selector<T>(
  source: () => T,
  equalsOrOptions: SelectorEquals<T> | SelectorOptions<T> = Object.is
): Selector<T> {
  const options =
    typeof equalsOrOptions === 'function'
      ? { equals: equalsOrOptions, name: undefined }
      : equalsOrOptions;
  const equals = options.equals ?? Object.is;
  const instance = requireInstance('selector()');
  const index = claimHook(instance, 'selector');
  let slot = instance.hooks[index] as SelectorSlot<T> | undefined;
  if (!slot) {
    slot = createSelector(instance, source, equals, options.name);
    instance.hooks[index] = slot;
  } else {
    slot.setSource(source, equals);
  }
  return slot.predicate;
}

const candidateCounts = new WeakMap<object, () => number>();

/** Primitive candidates a selector currently retains (tests and diagnostics). */
export function selectorCandidateCount(predicate: object): number {
  return candidateCounts.get(predicate)?.() ?? 0;
}

function createSelector<T>(
  owner: ComponentInstance,
  initialSource: () => T,
  initialEquals: SelectorEquals<T>,
  name?: string
): SelectorSlot<T> {
  const label = labelOf('selector', name);
  let source = initialSource;
  let equals = initialEquals;
  let value: T;
  let hasValue = false;
  const primitives = new Map<unknown, CandidateSource>();
  const objects = new WeakMap<object, CandidateSource>();

  // A candidate entry is released once no computation reads it, but only
  // after the current work settles: a reader can take over the same entry
  // later in the run, and a discarded render restores the subscriptions it
  // replaced. Entries a failed render created without subscribing are swept
  // the same way.
  const sweepCandidates = new Set<CandidateSource>();
  let sweepQueued = false;
  const sweep = () => {
    sweepQueued = false;
    for (const entry of sweepCandidates) {
      if (entry._observers?.size) continue;
      const candidate = entry.candidate;
      if (
        (typeof candidate === 'object' && candidate !== null) ||
        typeof candidate === 'function'
      ) {
        if (objects.get(candidate as object) === entry) {
          objects.delete(candidate as object);
        }
      } else if (primitives.get(candidate) === entry) {
        primitives.delete(candidate);
      }
    }
    sweepCandidates.clear();
  };
  const queueSweep = (entry: CandidateSource) => {
    sweepCandidates.add(entry);
    if (sweepQueued) return;
    sweepQueued = true;
    queueTask(sweep);
  };

  const candidateSource = (candidate: unknown, create: boolean) => {
    const isObject =
      (typeof candidate === 'object' && candidate !== null) ||
      typeof candidate === 'function';
    let entry = isObject
      ? objects.get(candidate as object)
      : primitives.get(candidate);
    if (!entry && create) {
      const created: CandidateSource = { _observers: null, candidate };
      created._unobserved = () => queueSweep(created);
      queueSweep(created);
      entry = created;
      if (isObject) objects.set(candidate as object, entry);
      else primitives.set(candidate, entry);
    }
    return entry;
  };

  const notifyChange = (previous: T, next: T) => {
    if (equals !== Object.is) {
      if (untrack(() => equals(previous, next))) return;
      for (const entry of primitives.values()) notifySource(entry);
      // Object candidates are only reachable through the WeakMap; readers
      // re-check on their own next read, so notify the watcher instead.
      notifySource(allObjects);
      return;
    }
    const a = candidateSource(previous, false);
    if (a) notifySource(a);
    const b = candidateSource(next, false);
    if (b) notifySource(b);
  };
  const allObjects: Source = { _observers: null };

  const watcher = new Computation<void>(
    owner,
    () => {
      const next = runWithOwner(owner, source);
      if (hasValue && !Object.is(value, next)) {
        const previous = value;
        notifyChange(previous, next);
        value = next;
      } else {
        value = next;
        hasValue = true;
      }
    },
    effectScheduler('render', owner.depth),
    null
  );
  watcher._derived = true;
  if (name) watcher.name = name;
  watcher.run();

  const predicate = ((candidate: T) => {
    if (watcher.disposed) {
      throw new Error(`${label} owner has been disposed`);
    }
    if (watcher._running) {
      throw new Error(`${label} cannot read itself recursively`);
    }
    if (watcher.stale) watcher.update();
    if (isTracking()) {
      trackSource(candidateSource(candidate, true)!);
      // Comparator changes can affect every candidate, including objects in
      // the WeakMap that cannot be enumerated for targeted invalidation.
      trackSource(allObjects);
    }
    return untrack(() => equals(value, candidate));
  }) as Selector<T>;
  candidateCounts.set(predicate, () => primitives.size);

  return {
    predicate,
    setSource(nextSource, nextEquals) {
      if (nextSource === source && nextEquals === equals) return;
      const previousSource = source;
      const previousEquals = equals;
      const sources = new Set(watcher._sources ?? []);
      recordUndo(() => {
        source = previousSource;
        equals = previousEquals;
        watcher.restoreSources(sources);
        watcher.invalidate();
        notifySource(allObjects);
      });
      const comparatorChanged = equals !== nextEquals;
      equals = nextEquals;
      if (comparatorChanged) {
        notifySource(allObjects, getTrackingComputation() ?? undefined);
      }
      if (nextSource !== source) {
        source = nextSource;
        watcher.invalidate();
        watcher.update();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// getSignal()

export function getSignal(): AbortSignal {
  const instance = getCurrentInstance();
  if (!instance) {
    throw new Error(
      'getSignal() can only be called during component render execution.'
    );
  }
  return instance.signal;
}
