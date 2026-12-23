/**
 * Error boundaries of a server render.
 *
 * Portal content renders after the tree, when the output of the boundary around
 * its writer is already written. Such a failure is recorded against that
 * boundary and the tree is rendered again, with the boundary failing as soon as
 * its subtree has rendered, so that everything the subtree wrote or registered
 * is discarded like after any other failure. A boundary is told apart by its
 * place in the owner tree, which does not depend on what other boundaries
 * render: under its parent boundary, in that one's subtree or fallback, or
 * under the portal content of one writer and host.
 */

import { ComponentInstance } from '../core/component/instance';
import { Owner } from '../core/reactive/owner';
import type { RenderContext } from './context';

export class ServerBoundaries {
  /** Failures of portal content, by the boundary that takes each. */
  private readonly failures = new Map<string, unknown>();
  private readonly reported = new Set<string>();
  private ids = new WeakMap<Owner, string>();
  /** Where the places below an owner are counted from. */
  private labels = new WeakMap<Owner, string>();
  private caught = new WeakSet<Owner>();
  /** Set when the current pass's output has to be discarded. */
  retry = false;

  startPass(): void {
    this.ids = new WeakMap();
    this.labels = new WeakMap();
    this.caught = new WeakSet();
    this.retry = false;
  }

  /** The first portal failure recorded, if any. */
  get failure(): unknown {
    return this.failures.values().next().value;
  }

  private placeOf(owner: Owner): string {
    let place = '';
    for (let at: Owner | null = owner; at; at = at.parent) {
      const label = this.labels.get(at);
      if (label !== undefined) return label + place;
      place = `/${at.ownedIndex}${place}`;
    }
    return place;
  }

  register(instance: ComponentInstance): void {
    const id = this.placeOf(instance);
    this.ids.set(instance, id);
    this.labels.set(instance, id);
  }

  /** The owner to render a writer's content under, at one of its hosts. */
  contentOwner(writer: Owner, host: Owner): Owner {
    const owner = new Owner(writer);
    this.labels.set(owner, `${this.placeOf(writer)}@(${this.placeOf(host)})`);
    return owner;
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
    this.labels.set(instance, `${id}f`);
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
  // Holds the resource snapshots; replaced, never changed in place.
  const { hydrationData } = ctx;
  return () => {
    ctx.hydrationData = hydrationData;
    ctx.deferredBoundaries.length = boundaries;
    if (ctx.ssrStyles.size === styles) return;
    for (const id of [...ctx.ssrStyles.keys()].slice(styles)) {
      ctx.ssrStyles.delete(id);
    }
  };
}

/**
 * A pass repeats only for a failure that another one's fallback brought about,
 * so only a render that differs from pass to pass gets this far.
 */
const MAX_PASSES = 100;

/** Run `pass` until no portal content failure is left for a boundary to take. */
export function renderPasses<T>(
  ctx: RenderContext,
  pass: (boundaries: ServerBoundaries, replay: boolean) => T
): T {
  const boundaries = new ServerBoundaries();
  const restore = captureCollectedData(ctx);
  const { keyCounter } = ctx;
  const { nextHostId, nextWriteOrder } = ctx.ssrPortals;
  for (let count = 0; count < MAX_PASSES; count++) {
    boundaries.startPass();
    const result = pass(boundaries, count > 0);
    if (!boundaries.retry) return result;
    restore();
    ctx.keyCounter = keyCounter;
    ctx.ssrPortals = { slots: new Map(), nextHostId, nextWriteOrder };
  }
  throw boundaries.failure;
}
