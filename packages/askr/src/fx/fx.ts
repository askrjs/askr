import { queueTask as enqueueRuntimeTask } from '../core/reactive/scheduler';
import {
  currentComponent as getCurrentComponentInstance,
  currentOwner as getCurrentLifecycleOwner,
  withOwner as withLifecycleOwner,
} from '../core/api/hooks';
import type { Owner as OwnershipRecord } from '../core/reactive/owner';

/** The owner an event arrives under, else the owner that created the handler. */
function captureLifecycleOwner(): () => OwnershipRecord | null {
  const captured = getCurrentLifecycleOwner();
  return () => getCurrentLifecycleOwner() ?? captured;
}

function ownCleanup(owner: OwnershipRecord, cleanup: () => void): void {
  owner.onCleanup(cleanup);
}
import type { ComponentInstance } from '../core/api/hooks';
import {
  createEventTimer,
  type CreateTimer,
  type EdgeOptions,
  type EventTimer,
} from './event-timer';
import { isPromiseLike } from '../common/promise';
import { reportUncaughtError } from '../common/report-error';
import { noopEventListener, noopEventListenerWithFlush } from './noop';
import { createDebouncer, createThrottler, type RetryOptions } from './timing';

export type CancelFn = () => void;
export type RetryOutcome<T> =
  | { status: 'success'; value: T }
  | { status: 'error'; error: unknown }
  | { status: 'cancelled' };

// Platform-specific timer handle types
type TimeoutHandle = ReturnType<typeof setTimeout> | null;
// rAF may fall back to setTimeout in some environments/tests, include both
type RafHandle =
  | ReturnType<typeof requestAnimationFrame>
  | ReturnType<typeof setTimeout>
  | null;
// requestIdleCallback may be unavailable; allow setTimeout fallback handle
type IdleHandle =
  | ReturnType<typeof requestIdleCallback>
  | ReturnType<typeof setTimeout>
  | null;

function throwIfDuringRender(): void {
  const inst = getCurrentComponentInstance();
  if (inst !== null) {
    throw new Error(
      '[Askr] calling FX handler during render is not allowed. Move calls to event handlers or effects.'
    );
  }
}

/**
 * Schedule a user callback through the runtime scheduler. Its errors are
 * reported like a native listener's (reportError) so the rest of the flush
 * still runs.
 */
function enqueueUserCallback(fn: () => void) {
  enqueueRuntimeTask(() => {
    try {
      fn();
    } catch (err) {
      reportUncaughtError(err);
    }
  });
}

const noopRelease = (): void => {};

/** Each owner's scheduled work that has not settled yet. */
const unsettled = new WeakMap<OwnershipRecord, Set<() => void>>();

// Its own function: the cleanup lives as long as the owner, so it must not
// share a scope with any one piece of work.
function trackUnsettled(owner: OwnershipRecord): Set<() => void> {
  const pending = new Set<() => void>();
  unsettled.set(owner, pending);
  // One cleanup however much work is scheduled.
  owner.onCleanup(() => {
    unsettled.delete(owner);
    for (const stop of pending) stop();
  });
  return pending;
}

/**
 * Cancel scheduled work when the component whose committed lifecycle
 * (mount/commit operation, task, watch callback, or event handler) scheduled
 * it is cleaned up. Returns a release function for work that settles first,
 * which drops everything the work captured.
 */
function cancelWithLifecycleOwner(
  owner: OwnershipRecord | null,
  cancel: () => void
): () => void {
  if (!owner) return noopRelease;
  if (owner.disposed) {
    cancel();
    return noopRelease;
  }
  const pending = unsettled.get(owner) ?? trackUnsettled(owner);
  pending.add(cancel);
  return () => {
    pending.delete(cancel);
  };
}

/** Run a wrapped handler later as the lifetime that received its event. */
function enqueueOwnedHandler(
  handler: EventListener,
  event: Event,
  owner: OwnershipRecord | null
): void {
  enqueueUserCallback(() =>
    withLifecycleOwner(owner, () => handler.call(null, event))
  );
}

/** Schedule a native listener under the owner that created it. */
export function scheduleEventHandler(handler: EventListener): EventListener {
  const resolveOwner = captureLifecycleOwner();
  return (event: Event) => {
    enqueueOwnedHandler(handler, event, resolveOwner());
  };
}

const deliverToOwner = (
  event: Event,
  owner: OwnershipRecord | null,
  handler: EventListener
) => enqueueOwnedHandler(handler, event, owner);

/**
 * The timer behind one event wrapper. A wrapper created during a component
 * render shares its component's single cleanup; one created elsewhere is
 * cancelled with the current lifecycle owner.
 */
function eventTimer(
  instance: ComponentInstance | null,
  kind: string,
  createTimer: CreateTimer,
  handler: EventListener,
  ms: number,
  options?: EdgeOptions
): EventTimer<OwnershipRecord | null> {
  const timer = createEventTimer(
    instance,
    kind,
    createTimer,
    deliverToOwner,
    handler,
    ms,
    options
  );
  if (!instance) {
    const owner = getCurrentLifecycleOwner();
    if (owner) ownCleanup(owner, timer.cancel);
  }
  return timer;
}

/** A timer that runs once per animation frame with the latest call. */
const createFrameTimer: CreateTimer = (invoke) => {
  let frameId: RafHandle = null;
  let lastArgs: unknown[] | null = null;

  return {
    idle: () => frameId === null,
    call(_thisArg, args) {
      lastArgs = args;
      if (frameId !== null) return;
      const rAF =
        typeof requestAnimationFrame !== 'undefined'
          ? requestAnimationFrame
          : (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16);

      frameId = rAF(() => {
        frameId = null;
        const pending = lastArgs;
        lastArgs = null;
        if (pending) invoke(null, pending);
      });
    },
    cancel() {
      if (frameId !== null) {
        // If frameId is numeric and cancelAnimationFrame is available, use it;
        // otherwise fall back to clearTimeout for the setTimeout fallback.
        if (
          typeof cancelAnimationFrame !== 'undefined' &&
          typeof frameId === 'number'
        ) {
          cancelAnimationFrame(frameId);
        } else {
          clearTimeout(frameId as ReturnType<typeof setTimeout>);
        }
        frameId = null;
      }
      lastArgs = null;
    },
  };
};

// ---------- Event handlers ----------

/**
 * Wrap an event handler so rapid events are coalesced and delayed by `ms`.
 * A wrapper set directly as an event prop keeps its timer across renders.
 */
export function debounceEvent(
  ms: number,
  handler: EventListener,
  options?: { leading?: boolean; trailing?: boolean }
): EventListener & { cancel(): void; flush(): void } {
  const inst = getCurrentComponentInstance();
  // On SSR, event handlers are inert
  if (inst && inst.server) {
    return noopEventListenerWithFlush;
  }

  const resolveOwner = captureLifecycleOwner();
  const timer = eventTimer(
    inst,
    'debounce',
    createDebouncer,
    handler,
    ms,
    options
  );

  const debounced = function (this: unknown, ev: Event) {
    // Disallow using returned handler during render
    throwIfDuringRender();
    timer.call(ev, resolveOwner());
  } as EventListener & { cancel(): void; flush(): void };

  debounced.cancel = timer.cancel;
  debounced.flush = timer.flush;
  timer.attach(debounced);

  return debounced;
}

/**
 * Wrap an event handler so it runs at most once per `ms` interval.
 * A wrapper set directly as an event prop keeps its timer across renders.
 */
export function throttleEvent(
  ms: number,
  handler: EventListener,
  options?: { leading?: boolean; trailing?: boolean }
): EventListener & { cancel(): void } {
  const inst = getCurrentComponentInstance();
  if (inst && inst.server) {
    return noopEventListener;
  }

  const resolveOwner = captureLifecycleOwner();
  const timer = eventTimer(
    inst,
    'throttle',
    createThrottler,
    handler,
    ms,
    options
  );

  const throttled = function (this: unknown, ev: Event) {
    throwIfDuringRender();
    timer.call(ev, resolveOwner());
  } as EventListener & { cancel(): void };

  throttled.cancel = timer.cancel;
  timer.attach(throttled);

  return throttled;
}

/**
 * Wrap an event handler so it runs at most once per animation frame, using the
 * latest event. A wrapper set directly as an event prop keeps its pending
 * frame across renders.
 */
export function rafEvent(
  handler: EventListener
): EventListener & { cancel(): void } {
  const inst = getCurrentComponentInstance();
  if (inst && inst.server) {
    return noopEventListener;
  }

  const resolveOwner = captureLifecycleOwner();
  const timer = eventTimer(inst, 'raf', createFrameTimer, handler, 0);

  const fn = function (this: unknown, ev: Event) {
    throwIfDuringRender();
    timer.call(ev, resolveOwner());
  } as EventListener & { cancel(): void };

  fn.cancel = timer.cancel;
  timer.attach(fn);

  return fn;
}

// ---------- Scheduled work ----------

/**
 * Schedule `fn` after `ms`; returns a cancel function. Called from a mounted
 * component's task, watch callback, or event handler, it is also cancelled
 * when that component is cleaned up.
 */
export function scheduleTimeout(ms: number, fn: () => void): CancelFn {
  throwIfDuringRender();
  const owner = getCurrentLifecycleOwner();
  let release = noopRelease;
  let settled = false;
  const run = () => {
    if (settled) return;
    settled = true;
    release();
    withLifecycleOwner(owner, fn);
  };

  let id: TimeoutHandle = setTimeout(() => {
    id = null;
    enqueueUserCallback(run);
  }, ms);

  const cancel = () => {
    settled = true;
    if (id !== null) {
      clearTimeout(id);
      id = null;
    }
    release();
  };

  release = cancelWithLifecycleOwner(owner, cancel);
  return cancel;
}

/**
 * Schedule `fn` during browser idle time; returns a cancel function. Called
 * from a mounted component's task, watch callback, or event handler, it is
 * also cancelled when that component is cleaned up.
 */
export function scheduleIdle(
  fn: () => void,
  options?: { timeout?: number }
): CancelFn {
  throwIfDuringRender();
  const owner = getCurrentLifecycleOwner();
  let release = noopRelease;
  let settled = false;
  const run = () => {
    if (settled) return;
    settled = true;
    release();
    withLifecycleOwner(owner, fn);
  };

  let id: IdleHandle = null;
  let usingRIC = false;

  if (typeof requestIdleCallback !== 'undefined') {
    usingRIC = true;
    id = requestIdleCallback(() => {
      id = null;
      enqueueUserCallback(run);
    }, options);
  } else {
    // Fallback: schedule on next macrotask
    id = setTimeout(() => {
      id = null;
      enqueueUserCallback(run);
    }, 0);
  }

  const cancel = () => {
    settled = true;
    if (id !== null) {
      // If using requestIdleCallback and available, call cancelIdleCallback for numeric ids.
      if (
        usingRIC &&
        typeof cancelIdleCallback !== 'undefined' &&
        typeof id === 'number'
      ) {
        cancelIdleCallback(id);
      } else {
        clearTimeout(id as ReturnType<typeof setTimeout>);
      }
      id = null;
    }
    release();
  };

  release = cancelWithLifecycleOwner(owner, cancel);
  return cancel;
}

/**
 * Run `fn`, retrying with backoff on failure. Called from a mounted
 * component's task, watch callback, or event handler, pending attempts are
 * also cancelled when that component is cleaned up.
 */
export function scheduleRetry<T>(
  fn: () => Promise<T>,
  options?: RetryOptions
): { cancel(): void; result: Promise<RetryOutcome<T>> } {
  throwIfDuringRender();

  const {
    maxAttempts = 3,
    delayMs = 100,
    backoff = (i: number) => delayMs * Math.pow(2, i),
  } = options || {};

  const owner = getCurrentLifecycleOwner();
  let cancelled = false;
  let retryId: TimeoutHandle = null;
  let release = noopRelease;
  let resolveResult!: (outcome: RetryOutcome<T>) => void;
  const result = new Promise<RetryOutcome<T>>((resolve) => {
    resolveResult = resolve;
  });

  const settle = (outcome: RetryOutcome<T>) => {
    if (cancelled) return;
    cancelled = true;
    release();
    resolveResult(outcome);
  };

  const attempt = (index: number) => {
    retryId = null;
    if (cancelled) return;
    // Run user fn inside scheduler
    enqueueRuntimeTask(() => {
      if (cancelled) return;
      let p: Promise<T>;
      try {
        p = withLifecycleOwner(owner, fn);
      } catch (e) {
        settle({ status: 'error', error: e });
        reportUncaughtError(e);
        return;
      }
      if (!isPromiseLike(p)) {
        settle({
          status: 'error',
          error: new TypeError('scheduleRetry callback must return a promise'),
        });
        return;
      }
      // The last attempt's rejection, like a throwing backoff(), has no
      // other observer, so it is reported rather than dropped.
      Promise.resolve(p)
        .then(
          (value) => settle({ status: 'success', value }),
          (error: unknown) => {
            if (cancelled) return;
            if (index + 1 < maxAttempts) {
              try {
                retryId = setTimeout(() => {
                  attempt(index + 1);
                }, backoff(index));
              } catch (backoffError) {
                settle({ status: 'error', error: backoffError });
                reportUncaughtError(backoffError);
              }
            } else {
              settle({ status: 'error', error });
              reportUncaughtError(error);
            }
          }
        )
        .catch((error: unknown) => {
          settle({ status: 'error', error });
          reportUncaughtError(error);
        });
    });
  };

  const cancel = () => {
    if (retryId !== null) {
      clearTimeout(retryId);
      retryId = null;
    }
    settle({ status: 'cancelled' });
  };

  release = cancelWithLifecycleOwner(owner, cancel);

  // Start first attempt
  attempt(0);

  return { cancel, result };
}
