/**
 * Timer state behind `debounceEvent`, `throttleEvent`, and `rafEvent`.
 *
 * Every wrapper starts with state of its own. A component that renders again
 * creates a new wrapper, and when the renderer commits it over the previous one
 * on the same element it takes that wrapper's state over, so the timer runs on.
 * Nothing moves before the commit. A pending call keeps the handler that
 * received its event.
 */

import { markTakeOver, onlyHolder } from '../common/listener-takeover';
import type { ComponentInstance } from '../core/api/hooks';

/** The pending work of one timer. */
export interface Timer {
  call(thisArg: unknown, args: unknown[]): void;
  cancel(): void;
  flush?(): void;
  update?(ms: number, options?: EdgeOptions): void;
  idle(): boolean;
}

export interface EdgeOptions {
  leading?: boolean;
  trailing?: boolean;
}

export type CreateTimer = (
  invoke: (thisArg: unknown, args: unknown[]) => void,
  ms: number,
  options?: EdgeOptions
) => Timer;

/** What a wrapper and its successors on an element share. */
interface TimerState {
  /** Created by the first call. */
  timer: Timer | null;
}

const STATE = Symbol('askr.event-timer-state');

interface Wrapper {
  [STATE]?: () => TimerState;
}

/** The states of one component's wrappers that may have a timer running. */
interface Running {
  states: Set<TimerState>;
  pruneAt: number;
}

const components = new WeakMap<ComponentInstance, Running>();
const FIRST_PRUNE = 8;

function runningIn(instance: ComponentInstance): Running {
  let running = components.get(instance);
  if (!running) {
    const created: Running = { states: new Set(), pruneAt: FIRST_PRUNE };
    components.set(instance, (running = created));
    // One cleanup per component, however often it renders.
    instance.onCleanup(() => {
      for (const state of created.states) state.timer?.cancel();
      created.states.clear();
    });
  }
  return running;
}

/** Forget finished timers as new ones start, so old wrappers cost nothing. */
function track(running: Running, state: TimerState): void {
  const { states } = running;
  if (states.has(state)) return;
  if (states.size >= running.pruneAt) {
    for (const other of states) {
      if (other.timer!.idle()) states.delete(other);
    }
    running.pruneAt = Math.max(FIRST_PRUNE, states.size * 2);
  }
  states.add(state);
}

export interface EventTimer<TContext> {
  call(event: Event, context: TContext): void;
  cancel(): void;
  flush(): void;
  /** Make `wrapper` able to hand its state to, or take it from, another. */
  attach(wrapper: EventListener): void;
}

export function createEventTimer<TContext>(
  instance: ComponentInstance | null,
  kind: string,
  createTimer: CreateTimer,
  deliver: (event: Event, context: TContext, handler: EventListener) => void,
  handler: EventListener,
  ms: number,
  options?: EdgeOptions
): EventTimer<TContext> {
  let state: TimerState = { timer: null };
  let taken = false;
  const running = instance ? runningIn(instance) : null;

  const takeOver = (previous: EventListener) => {
    const source = onlyHolder(previous, kind) as Wrapper | undefined;
    const inherited = source?.[STATE]?.();
    // Only a wrapper that has not been used yet takes over, and only once: one
    // wrapper on several elements keeps a single timer.
    if (!taken && !state.timer && inherited) state = inherited;
    taken = true;
  };

  return {
    call(event, context) {
      let { timer } = state;
      if (timer) timer.update?.(ms, options);
      else {
        state.timer = timer = createTimer(
          (_thisArg, [received, from, listener]) =>
            deliver(
              received as Event,
              from as TContext,
              listener as EventListener
            ),
          ms,
          options
        );
      }
      if (running) track(running, state);
      timer.call(null, [event, context, handler]);
    },
    cancel: () => state.timer?.cancel(),
    flush: () => state.timer?.flush?.(),
    attach(wrapper) {
      (wrapper as Wrapper)[STATE] = () => state;
      markTakeOver(wrapper, kind, takeOver);
    },
  };
}
