/**
 * Error boundaries of a server render.
 *
 * Portal content renders after the tree, when the output of the boundary around
 * its writer is already written. Such a failure is recorded against that
 * boundary and the tree is rendered again, with the boundary failing as soon as
 * its subtree has rendered, so that everything the subtree wrote or registered
 * is discarded like after any other failure. Boundaries are told apart by the
 * order in which they render, which a server render keeps from pass to pass.
 */

import { ComponentInstance } from '../core/component/instance';
import type { Owner } from '../core/reactive/owner';
import type { RenderContext } from './context';

export class ServerBoundaries {
  /** Failures of portal content, by the boundary that takes each. */
  private readonly failures = new Map<number, unknown>();
  private readonly reported = new Set<number>();
  private ids = new WeakMap<Owner, number>();
  private caught = new WeakSet<Owner>();
  private next = 0;
  /** Set when the current pass's output has to be discarded. */
  retry = false;

  startPass(): void {
    this.ids = new WeakMap();
    this.caught = new WeakSet();
    this.next = 0;
    this.retry = false;
  }

  register(instance: ComponentInstance): void {
    this.ids.set(instance, this.next++);
  }

  /** Throw the portal failure an earlier pass gave `instance`, if any. */
  throwRecorded(instance: ComponentInstance): void {
    const id = this.ids.get(instance)!;
    if (this.failures.has(id)) throw this.failures.get(id);
  }

  /** Hand `error` to `instance`, which reports it only once over all passes. */
  accept(instance: ComponentInstance, error: unknown): boolean {
    const id = this.ids.get(instance)!;
    this.caught.add(instance);
    const reported = this.reported.has(id);
    this.reported.add(id);
    return instance.boundary!(error, false, reported);
  }

  /**
   * Record a portal content failure against the nearest boundary of the first
   * of `owners` that has one not already showing its fallback.
   */
  capture(error: unknown, ...owners: Array<Owner | null>): boolean {
    for (const owner of owners) {
      for (let current = owner; current; current = current.parent) {
        if (
          current instanceof ComponentInstance &&
          current.boundary &&
          !this.caught.has(current)
        ) {
          const id = this.ids.get(current)!;
          if (!this.failures.has(id)) this.failures.set(id, error);
          this.retry = true;
          return true;
        }
      }
    }
    return false;
  }
}

/**
 * What a subtree adds to the request's collected data besides its markup.
 * The returned function takes it back.
 */
export function captureCollectedData(ctx: RenderContext): () => void {
  const styles = ctx.ssrStyles.size;
  const boundaries = ctx.deferredBoundaries.length;
  return () => {
    ctx.deferredBoundaries.length = boundaries;
    if (ctx.ssrStyles.size === styles) return;
    for (const id of [...ctx.ssrStyles.keys()].slice(styles)) {
      ctx.ssrStyles.delete(id);
    }
  };
}

/** Run `pass` until no portal content failure is left for a boundary to take. */
export function renderPasses<T>(
  ctx: RenderContext,
  pass: (boundaries: ServerBoundaries) => T
): T {
  const boundaries = new ServerBoundaries();
  const restore = captureCollectedData(ctx);
  const { keyCounter } = ctx;
  const { nextHostId, nextWriteOrder } = ctx.ssrPortals;
  for (;;) {
    boundaries.startPass();
    const result = pass(boundaries);
    if (!boundaries.retry) return result;
    restore();
    ctx.keyCounter = keyCounter;
    ctx.ssrPortals = { slots: new Map(), nextHostId, nextWriteOrder };
  }
}
