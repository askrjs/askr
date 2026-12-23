/**
 * Reactive graph.
 *
 * Sources hold values; computations derive values or perform effects from
 * the sources they read. A write marks direct observers DIRTY and everything
 * downstream of them CHECK. A computation that is read (or run by the
 * scheduler) first brings its CHECK sources up to date and only re-runs if
 * one of them actually changed, so updates are glitch-free and unchanged
 * derived values cut propagation off.
 *
 * Invariant: a value that is marked stale always has its readers scheduled or
 * gets read again. A mark stops at a computation that is already stale, so
 * one that loses that guarantee is flagged `_dropped`: the next mark passes
 * through it and reaches its readers. It is lost when the scheduler abandons
 * a run, when a comparison throws, when a failed or discarded run keeps a
 * subscription to a stale value it did not read, and when a value changes
 * for a reader that did not ask for it.
 *
 * There is one subscriber kind. `derive()`, `selector()`, fine-grained
 * bindings, `watch()`, and component renders are all computations; they
 * differ only in how they are scheduled when they go stale.
 */

import { Owner } from './owner';

const CLEAN = 0;
const CHECK = 1;
const DIRTY = 2;
type NodeState = typeof CLEAN | typeof CHECK | typeof DIRTY;

export interface Source {
  _observers: Set<Computation> | null;
  /** Called when the last observer stops reading this source. */
  _unobserved?(): void;
}

function unobserve(source: Source, observer: Computation): void {
  const observers = source._observers;
  if (!observers?.delete(observer) || observers.size > 0) return;
  source._unobserved?.();
}

export type Equals<T> = (a: T, b: T) => boolean;

let tracking: Computation | null = null;
let trackingSources: Set<Source> | null = null;

/**
 * Record a read, subscribing at once when the running computation was not
 * already observing the source. A write to it later in the same run (by the
 * computation itself or by something it calls) then reaches the computation
 * instead of being lost; `setSources` drops the subscriptions not read.
 */
function track(source: Source): void {
  if (!trackingSources) return;
  // One hash lookup on a repeated read: the size tells whether it was new.
  const before = trackingSources.size;
  trackingSources.add(source);
  if (trackingSources.size === before) return;
  const observer = tracking as Computation;
  if (!observer._sources?.has(source)) {
    (source._observers ??= new Set()).add(observer);
  }
}

/** Notify every observer of `source` that its value changed. */
export function notifySource(source: Source, except?: Computation): void {
  const observers = source._observers;
  if (!observers) return;
  for (const observer of observers) {
    if (observer !== except) observer._mark(DIRTY);
  }
}

/** Record a read of `source` by the running computation. */
export function trackSource(source: Source): void {
  track(source);
}

export function isTracking(): boolean {
  return trackingSources !== null;
}

export function getTrackingComputation(): Computation | null {
  return tracking;
}

/** Computations a held write has marked stale and not yet scheduled. */
let held: Computation[] | null = null;

/** Derived computations (derive, selector) currently running, nested. */
let derivedRunDepth = 0;

/**
 * Whether a derived computation is running, even inside `untrack()`, which
 * hides reads from tracking but does not make a write acceptable.
 */
export function isDerivedRunActive(): boolean {
  return derivedRunDepth > 0;
}

export function untrack<T>(fn: () => T): T {
  const previous = tracking;
  const previousSources = trackingSources;
  tracking = null;
  trackingSources = null;
  try {
    return fn();
  } finally {
    tracking = previous;
    trackingSources = previousSources;
  }
}

export class Signal<T> implements Source {
  _observers: Set<Computation> | null = null;
  _value: T;
  readonly _equals: Equals<T>;
  /** Debug name, shown in diagnostics. */
  name: string | null = null;

  constructor(value: T, equals: Equals<T> = Object.is) {
    this._value = value;
    this._equals = equals;
  }

  read(): T {
    track(this);
    return this._value;
  }

  peek(): T {
    return this._value;
  }

  /** Returns true when the value changed and observers were notified. */
  write(value: T, equalAlreadyChecked = false): boolean {
    if (!equalAlreadyChecked && this._equals(this._value, value)) return false;
    this._value = value;
    notifySource(this);
    return true;
  }
}

export type Scheduler = (computation: Computation) => void;

export class Computation<T = unknown> extends Owner implements Source {
  _observers: Set<Computation> | null = null;
  _sources: Set<Source> | null = null;
  _state: NodeState = DIRTY;
  _fn: () => T;
  _value: T | undefined = undefined;
  _error: unknown = undefined;
  _hasError = false;
  /** A run has produced a value; the first value is never compared. */
  _hasValue = false;
  _running = false;
  /** The CHECK walk is inside this computation (cycle guard). */
  _walking = false;
  /** A derive() or selector() computation: writes from inside it are rejected. */
  _derived = false;
  /** Debug name, shown in loop-guard and circular-dependency errors. */
  name: string | null = null;
  /** Sources read so far by the run in progress. */
  _tracked: Set<Source> | null = null;
  _invalidatedWhileRunning = false;
  /** Stale, but nothing will run it unless another mark gets through. */
  _dropped = false;
  /** The run in progress failed and reported the error itself. */
  private _failureReported = false;
  /** Since a run failed: what the last run that completed read. */
  private _completedSources: ReadonlySet<Source> | null = null;
  readonly _equals: Equals<T> | null;
  readonly _failedRunSources: 'union' | 'previous';
  /** How this computation reacts to going stale; null for lazily read values. */
  _schedule: Scheduler | null;

  constructor(
    owner: Owner | null,
    fn: () => T,
    schedule: Scheduler | null,
    equals: Equals<T> | null = Object.is,
    failedRunSources: 'union' | 'previous' = 'union'
  ) {
    super(owner);
    this._fn = fn;
    this._schedule = schedule;
    this._equals = equals;
    this._failedRunSources = failedRunSources;
  }

  /** Read the current value, recomputing if a source changed. */
  read(): T {
    if (this._running) {
      throw new Error(
        `Circular reactive dependency detected${
          this.name ? ` in "${this.name}"` : ''
        }.`
      );
    }
    track(this);
    this.update();
    if (this._hasError) throw this._error;
    return this._value as T;
  }

  get stale(): boolean {
    return this._state !== CLEAN;
  }

  /** Bring this computation up to date, running it only if a source changed. */
  update(): void {
    if (this.disposed) return;
    if (this._state === CHECK) {
      try {
        checkSources(this as Computation);
      } catch (error) {
        // Nothing is queued for it now, so the next change has to ask again.
        this.dropScheduled();
        throw error;
      }
    }
    if (this._state === DIRTY) {
      this.run();
    } else {
      this._state = CLEAN;
    }
  }

  /** Run unconditionally, tracking the sources read. */
  run(): void {
    if (this.disposed) return;
    const previous = tracking;
    const previousSources = trackingSources;
    const nextSources = new Set<Source>();
    tracking = this as Computation;
    trackingSources = nextSources;
    this._tracked = nextSources;
    this._running = true;
    if (this._derived) derivedRunDepth++;
    this._invalidatedWhileRunning = false;
    this._dropped = false;
    this._failureReported = false;
    let value: T | undefined;
    let error: unknown;
    let failed = false;
    try {
      value = this._fn();
    } catch (caught) {
      failed = true;
      error = caught;
    } finally {
      if (this._derived) derivedRunDepth--;
      this._running = false;
      this._tracked = null;
      tracking = previous;
      trackingSources = previousSources;
    }
    if (this.disposed) {
      // Disposal during the run already released the previous sources;
      // the reads of this run subscribed as they happened.
      for (const source of nextSources) unobserve(source, this as Computation);
      return;
    }
    this._state = this._invalidatedWhileRunning ? DIRTY : CLEAN;
    const incomplete = failed || this._failureReported;
    // Not what earlier failed runs read: that would grow with each of them.
    this._completedSources =
      incomplete && this._failedRunSources === 'union'
        ? (this._completedSources ?? this._sources ?? EMPTY)
        : null;
    this.setSources(
      failed && this._failedRunSources === 'previous'
        ? new Set(this._sources ?? EMPTY)
        : nextSources,
      this._completedSources,
      nextSources
    );
    // The run kept subscriptions to values it may not have read.
    if (incomplete && this._sources) passOnNextChange(this._sources);
    if (failed) {
      const changed = !this._hasError || this._error !== error;
      this._hasError = true;
      this._error = error;
      this._value = undefined;
      if (changed) this.markObserversDirty();
      if (this._schedule) throw error;
      return;
    }

    let changed = this._hasError || !this._hasValue || this._equals === null;
    if (!changed) {
      this._running = true;
      if (this._derived) derivedRunDepth++;
      try {
        changed = !untrack(() => this._equals!(this._value as T, value as T));
      } catch (caught) {
        // Keep the new value unpublished and retry on the next read. The
        // source walk may have consumed this invalidation already.
        this._state = DIRTY;
        this._dropped = true;
        throw caught;
      } finally {
        this._running = false;
        if (this._derived) derivedRunDepth--;
      }
    }
    this._hasError = false;
    this._hasValue = true;
    this._error = undefined;
    this._value = value;
    if (changed) this.markObserversDirty();
  }

  /** Replace the function this computation runs; it runs again on next update. */
  setFn(fn: () => T): void {
    this._fn = fn;
    this._mark(DIRTY);
  }

  /** Restore subscriptions captured before a discarded component pass. */
  restoreSources(sources: ReadonlySet<Source>): void {
    this._completedSources = null;
    this.setSources(new Set(sources), null, null);
    passOnNextChange(sources);
  }

  /**
   * The run in progress failed, but handles the error itself. Keep what the
   * last run read, so that a change to any of it runs this again.
   */
  keepSources(): void {
    this._failureReported = true;
  }

  /** Force a re-run on the next update, as if a source changed. */
  invalidate(): void {
    this._mark(DIRTY);
  }

  /** Retry after a later source change, without rerunning a discarded pass. */
  deferRetry(): void {
    if (this.disposed) return;
    this._state = DIRTY;
    this._dropped = true;
  }

  private markObserversDirty(): void {
    const observers = this._observers;
    if (!observers) return;
    for (const observer of observers) {
      // A clean observer did not ask for this value, so it is not queued:
      // its failed run kept the subscription without reading it.
      if (observer._state === CLEAN) observer._dropped = true;
      observer._state = DIRTY;
    }
  }

  /**
   * Make `next` the subscription set. Sources read in the run just finished
   * (`tracked`) are already subscribed, so any of them not kept are released
   * here along with the previous sources not in `next`. A failed run keeps
   * its previous subscriptions as well, so a change to anything either run
   * read retries it.
   */
  private setSources(
    next: Set<Source>,
    kept: ReadonlySet<Source> | null,
    tracked: ReadonlySet<Source> | null
  ): void {
    if (kept) for (const source of kept) next.add(source);
    const previous = this._sources;
    if (previous) {
      for (const source of previous) {
        if (!next.has(source)) unobserve(source, this as Computation);
      }
    }
    if (tracked) {
      // Everything in `next` is already subscribed: a tracked source was
      // linked when it was read, a kept previous source never left.
      if (tracked !== next) {
        for (const source of tracked) {
          if (!next.has(source)) unobserve(source, this as Computation);
        }
      }
    } else {
      for (const source of next) {
        (source._observers ??= new Set()).add(this as Computation);
      }
    }
    this._sources = next.size ? next : null;
  }

  /** Schedule a stale computation whose queued run was skipped. */
  reschedule(): void {
    if (this.disposed || this._state === CLEAN) return;
    this._dropped = false;
    this._wake();
  }

  /**
   * This computation's pending run was abandoned (loop guard, clear, or a
   * source that threw). It stays stale, and the next change schedules it
   * again.
   */
  dropScheduled(): void {
    if (this.disposed || this._state === CLEAN) return;
    this._dropped = true;
    if (this._sources) passOnNextChange(this._sources);
  }

  _mark(state: NodeState, from?: Source): void {
    if (this._markSelf(state, from)) propagateCheck(this as Computation);
  }

  /**
   * Record that this computation is stale and schedule it. Returns true when
   * the computations downstream of it must be marked CHECK as well.
   */
  _markSelf(state: NodeState, from?: Source): boolean {
    if (this.disposed) return false;
    // A direct write to a source, or a change behind a derived value this
    // run has already read, means the value read is stale; the run repeats.
    // A derived value not yet read in this run is brought up to date when
    // it is read, so its mark is ignored.
    if (
      this._running &&
      (state === DIRTY || (from !== undefined && this._tracked?.has(from)))
    ) {
      const firstInvalidation = !this._invalidatedWhileRunning;
      this._invalidatedWhileRunning = true;
      if (state > this._state) this._state = state;
      this._dropped = false;
      this._wake();
      return firstInvalidation;
    }
    const dropped = this._dropped;
    if (this._state >= state && !dropped) return false;
    const wasClean = this._state === CLEAN;
    if (state > this._state) this._state = state;
    if (!wasClean && !dropped) return false;
    this._dropped = false;
    this._wake();
    return true;
  }

  private _wake(): void {
    if (!this._schedule) return;
    if (held) held.push(this as Computation);
    else this._schedule(this as Computation);
  }

  protected override onDispose(): void {
    for (const source of this._sources ?? EMPTY) {
      unobserve(source, this as Computation);
    }
    this._sources = null;
    this._completedSources = null;
    this._observers = null;
  }
}

const EMPTY: ReadonlySet<Source> = new Set();

/**
 * Flag the stale derived values among `sources`, and below them, whose reader
 * will not read them: a later change would otherwise stop there.
 */
function passOnNextChange(sources: ReadonlySet<Source>): void {
  const pending: ReadonlySet<Source>[] = [sources];
  for (const set of pending) {
    for (const source of set) {
      if (
        source instanceof Computation &&
        !source._schedule &&
        source.stale &&
        !source._dropped
      ) {
        source._dropped = true;
        if (source._sources) pending.push(source._sources);
      }
    }
  }
}

/**
 * Mark everything downstream of `root` CHECK, depth first and in observer
 * order, with an explicit stack so a long chain does not overflow the call
 * stack.
 */
function propagateCheck(root: Computation): void {
  const first = root._observers;
  if (!first) return;
  const owners: Computation[] = [root];
  const cursors: Iterator<Computation>[] = [first.values()];
  while (owners.length > 0) {
    const top = owners.length - 1;
    const step = cursors[top]!.next();
    if (step.done) {
      owners.pop();
      cursors.pop();
      continue;
    }
    const observer = step.value;
    if (observer._markSelf(CHECK, owners[top])) {
      const observers = observer._observers;
      if (observers) {
        owners.push(observer);
        cursors.push(observers.values());
      }
    }
  }
}

/**
 * Bring the stale sources of `root` up to date, stopping at the first one
 * that changed it. The walk keeps its own stack, so the depth of a chain of
 * derived values is not limited by the call stack.
 */
function checkSources(root: Computation): void {
  const nodes: Computation[] = [root];
  const cursors: Iterator<Source>[] = [(root._sources ?? EMPTY).values()];
  root._walking = true;
  try {
    walkStaleSources(root, nodes, cursors);
  } finally {
    // A throwing run or comparator must not leave a node marked as walking,
    // or later walks would skip it as a cycle and read a stale value.
    for (const node of nodes) node._walking = false;
    root._walking = false;
  }
}

function walkStaleSources(
  root: Computation,
  nodes: Computation[],
  cursors: Iterator<Source>[]
): void {
  while (nodes.length > 0) {
    const top = nodes.length - 1;
    const node = nodes[top]!;
    let next: Computation | null = null;
    if (node._state === CHECK) {
      for (
        let step = cursors[top]!.next();
        !step.done;
        step = cursors[top]!.next()
      ) {
        const source = step.value;
        if (!(source instanceof Computation) || source.disposed) continue;
        if (source._state === CHECK) {
          // A source already being walked is a cycle; leave it alone.
          if (!source._walking) {
            next = source;
            break;
          }
        } else if (source._state === DIRTY) {
          source.run();
          if ((node._state as NodeState) === DIRTY) break;
        }
      }
    }
    if (next) {
      next._walking = true;
      nodes.push(next);
      cursors.push((next._sources ?? EMPTY).values());
      continue;
    }
    // This node's sources are settled (or one changed it): bring it current,
    // which lets its own observer in the walk see the result.
    nodes.pop();
    cursors.pop();
    node._walking = false;
    if (node !== root) {
      if (node._state === DIRTY) node.run();
      else node._state = CLEAN;
    }
  }
}

/** A write whose effect on other computations waits for a commit. */
export interface HeldWrite {
  /** Schedule what the write left stale. */
  publish(): void;
  /** Undo the write and the staleness it caused. */
  revert(): void;
}

/**
 * Write a value a render pass may still abandon. Everything downstream is
 * marked stale at once, so work the pass does itself reads the new value, but
 * nothing is scheduled until `publish()`.
 */
export function writeHeld<T>(signal: Signal<T>, value: T): HeldWrite {
  const previous = signal._value;
  const downstream = downstreamOf(signal);
  const restores = Array.from(downstream, snapshot);
  const woken: Computation[] = [];
  const outer = held;
  held = woken;
  try {
    signal.write(value);
  } finally {
    held = outer;
  }
  // Stale and not scheduled is what a dropped run is: a later change, such as
  // a reader's own state, marks and schedules it again.
  for (const computation of downstream) {
    if (computation.stale) computation._dropped = true;
  }
  return {
    publish() {
      for (const computation of woken) {
        if (computation.stale && !computation.disposed) {
          computation._dropped = false;
          computation._schedule!(computation);
        }
      }
    },
    revert() {
      signal._value = previous;
      for (const restore of restores) restore();
      // A derived value first computed since the write holds the abandoned
      // value and was in no snapshot.
      for (const computation of downstreamOf(signal)) {
        if (computation._derived && !downstream.has(computation)) {
          computation.deferRetry();
        }
      }
    },
  };
}

/** Everything that reads `source`, directly or through other computations. */
function downstreamOf(source: Source): Set<Computation> {
  const found = new Set<Computation>(source._observers);
  // A set's iterator also visits what is added while it runs.
  for (const computation of found) {
    for (const observer of computation._observers ?? []) found.add(observer);
  }
  return found;
}

/** How to put `computation` back as it is now. */
function snapshot(computation: Computation): () => void {
  const state = computation._state;
  const dropped = computation._dropped;
  // Marked again since the held write, by a change that stays: leave it stale.
  const remarked = () => computation.stale && !computation._dropped;
  if (!computation._derived) {
    return () => {
      if (remarked()) return;
      computation._state = state;
      computation._dropped = dropped;
    };
  }
  // A derived value may be recomputed before the write is undone.
  const { _value, _error, _hasError, _hasValue } = computation;
  const sources = new Set(computation._sources ?? []);
  return () => {
    if (computation.disposed || remarked()) return;
    if (computation._schedule) {
      computation.invalidate();
      return;
    }
    computation.restoreSources(sources);
    Object.assign(computation, { _value, _error, _hasError, _hasValue });
    computation._state = state;
    computation._dropped = dropped;
  };
}
