/**
 * ErrorBoundary: catches render failures in its subtree (and lifecycle
 * failures delivered to it) and renders a fallback until reset.
 */

import type {
  ErrorBoundaryFallbackRender,
  ErrorBoundaryProps,
} from '../../common/error-boundary';
import { logger } from '../../common/logger';
import { ELEMENT_TYPE, Fragment, STATIC_CHILDREN } from '../../common/jsx';
import { isDevelopmentEnvironment } from '../../common/env';
import { requireInstance, type ComponentInstance } from '../component/instance';
import { recordUndo } from '../component/journal';
import type { Owner } from '../reactive/owner';
import { NATIVE_TYPE } from '../view/children';
import { hookSlot, onCommit } from './hooks';

export type { ErrorBoundaryFallbackRender, ErrorBoundaryProps };

interface BoundarySlot {
  caught: boolean;
  error: unknown;
  resetKey: unknown;
  /** Set from catching an error until the fallback renders. */
  pending: boolean;
}

type BoundaryState = Pick<
  BoundarySlot,
  'caught' | 'error' | 'resetKey' | 'pending'
>;

function boundaryState(slot: BoundarySlot): BoundaryState {
  const { caught, error, resetKey, pending } = slot;
  return { caught, error, resetKey, pending };
}

function restoreBoundaryState(slot: BoundarySlot, previous: BoundaryState) {
  slot.caught = previous.caught;
  slot.error = previous.error;
  slot.resetKey = previous.resetKey;
  slot.pending = previous.pending;
}

const boundarySlots = new WeakMap<Owner, BoundarySlot>();
const recoveryHolds = new WeakMap<Owner, Set<() => void>>();

const discarded = new WeakMap<Owner, Set<() => void>>();

/**
 * Call `caught`, once for each catch that stands, if one of `boundaries`
 * catches the error that is discarding the current render. It does so before
 * this task ends.
 */
export function onCaughtDiscard(
  boundaries: readonly ComponentInstance[],
  caught: () => void
): void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    // A fallback that throws takes its catch back; the next boundary out has
    // to hear.
    recordUndo(() => {
      done = false;
    });
    caught();
  };
  for (const boundary of boundaries) {
    let waiting = discarded.get(boundary);
    if (!waiting) discarded.set(boundary, (waiting = new Set()));
    waiting.add(once);
  }
  queueMicrotask(() => {
    for (const boundary of boundaries) discarded.get(boundary)?.delete(once);
  });
}

/**
 * The ErrorBoundaries around `owner`, nearest first. Read while `owner` is
 * alive: disposal takes owners apart before their cleanups run.
 */
export function enclosingErrorBoundaries(owner: Owner): ComponentInstance[] {
  const boundaries: ComponentInstance[] = [];
  for (let current = owner.parent; current; current = current.parent) {
    if (boundarySlots.has(current)) {
      boundaries.push(current as ComponentInstance);
    }
  }
  return boundaries;
}

/** Whether `boundary` is showing its fallback. */
export function showsFallback(boundary: ComponentInstance): boolean {
  return boundarySlots.get(boundary)?.caught === true;
}

/**
 * While one of `boundaries` shows its fallback, defer `release` until that
 * boundary commits a recovery or ends. One that ends because an outer fallback
 * replaced it passes its holds on. Returns false (and does not call `release`)
 * when none is showing a fallback.
 */
export function holdUntilBoundaryRecovers(
  boundaries: readonly ComponentInstance[],
  release: () => void
): boolean {
  const boundary = boundaries.find(
    (each) => !each.disposed && boundarySlots.get(each)?.caught
  );
  if (!boundary) return false;
  let holds = recoveryHolds.get(boundary);
  if (!holds) {
    holds = new Set();
    recoveryHolds.set(boundary, holds);
    const outer = enclosingErrorBoundaries(boundary);
    boundary.onCleanup(() => {
      for (const held of takeHolds(boundary)) {
        if (!holdUntilBoundaryRecovers(outer, held)) held();
      }
    });
  }
  holds.add(release);
  return true;
}

function takeHolds(boundary: Owner): Iterable<() => void> {
  const holds = recoveryHolds.get(boundary) ?? [];
  recoveryHolds.delete(boundary);
  return holds;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function element(
  type: string | symbol,
  props: Record<string, unknown>
): unknown {
  // The fallback's child lists are fixed, like static JSX children.
  if (Array.isArray(props.children)) {
    Object.defineProperty(props.children, STATIC_CHILDREN, { value: true });
  }
  return { $$typeof: ELEMENT_TYPE, type, props, key: null };
}

function defaultFallback(error: unknown, reset: () => void): unknown {
  return element('div', {
    role: 'alert',
    'data-askr-error-boundary': 'true',
    style: {
      boxSizing: 'border-box',
      padding: '1rem',
      border: '1px solid currentColor',
      borderRadius: '0.75rem',
      display: 'grid',
      gap: '0.75rem',
      maxWidth: '100%',
    },
    children: [
      element('strong', {
        children: 'Something went wrong while rendering this view.',
      }),
      element('p', {
        style: { margin: '0' },
        children:
          'The app recovered into a visible fallback so the error is not hidden in the console.',
      }),
      element('details', {
        open: isDevelopmentEnvironment(),
        children: [
          element('summary', { children: 'Error details' }),
          element('pre', {
            style: {
              margin: '0',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            },
            children: errorMessage(error),
          }),
        ],
      }),
      element('button', {
        type: 'button',
        onClick: reset,
        children: 'Try again',
      }),
    ],
  });
}

export function ErrorBoundary(props: ErrorBoundaryProps): unknown {
  const instance = requireInstance('ErrorBoundary()');
  const slot = hookSlot<BoundarySlot>(instance, 'errorBoundary', () => ({
    caught: false,
    error: undefined,
    resetKey: props.resetKey,
    pending: false,
  }));
  if (!Object.is(slot.resetKey, props.resetKey)) {
    const previous = boundaryState(slot);
    recordUndo(() => restoreBoundaryState(slot, previous));
    slot.resetKey = props.resetKey;
    slot.caught = false;
    slot.error = undefined;
  }

  const previousBoundary = instance.boundary;
  instance.boundary = (error, relayed, reported) => {
    const failed = slot.caught && Object.is(slot.resetKey, props.resetKey);
    // A failure while showing the fallback belongs to an outer boundary. A
    // portal host can render several failing writers before this boundary has
    // rendered its fallback; those failures are all this boundary's.
    if (failed && !(relayed && slot.pending)) return false;
    if (!failed) {
      const previous = boundaryState(slot);
      recordUndo(() => restoreBoundaryState(slot, previous));
      slot.resetKey = props.resetKey;
      slot.caught = true;
      slot.error = error;
      slot.pending = true;
      for (const caught of discarded.get(instance) ?? []) caught();
      discarded.delete(instance);
    }
    // A server render repeats after portal content failed, and reports once.
    if (reported) return true;
    try {
      props.onError?.(error);
    } catch (hookError) {
      logger.error('[Askr] ErrorBoundary onError handler threw:', hookError);
    }
    logger.error('[Askr] ErrorBoundary caught render error:', error);
    return true;
  };
  recordUndo(() => {
    instance.boundary = previousBoundary;
  });

  boundarySlots.set(instance, slot);
  // Not undone when the render is discarded: a fallback that throws has had its
  // turn, and later failures belong further out.
  slot.pending = false;

  if (!slot.caught) {
    if (recoveryHolds.has(instance)) {
      onCommit(instance, () => {
        // A binding can fail while this render commits.
        if (slot.caught) return;
        for (const release of takeHolds(instance)) release();
      });
    }
    return {
      $$typeof: ELEMENT_TYPE,
      type: Fragment,
      props: { children: props.children },
      key: null,
    };
  }

  const reset = () => {
    if (!slot.caught) return;
    slot.caught = false;
    slot.error = undefined;
    instance.computation.invalidate();
  };
  const fallback = props.fallback;
  const output =
    typeof fallback === 'function'
      ? (fallback as ErrorBoundaryFallbackRender)(slot.error, reset)
      : (fallback ?? defaultFallback(slot.error, reset));
  return typeof Node !== 'undefined' && output instanceof Node
    ? element(NATIVE_TYPE, { node: output })
    : output;
}
