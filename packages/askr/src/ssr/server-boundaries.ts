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

import {
  countResourceVerificationSnapshots,
  dropResourceVerificationSnapshots,
} from '../common/render-context';
import { isEndlessPortalContent } from '../common/ssr-portals';
import { ComponentInstance } from '../core/component/instance';
import { Owner } from '../core/reactive/owner';
import type { RenderContext } from './context';

/** The keys between an owner and the one above it. */
export interface KeyChain {
  readonly key: string | number | symbol;
  readonly outer: KeyChain | null;
}

/** The places of the first `scanned` children of an owner that have keys. */
interface KeyedChildren {
  scanned: number;
  readonly counts: Map<string, number>;
  readonly segments: Map<Owner, string>;
}

export class ServerBoundaries {
  /** Failures of portal content, by the boundary that takes each. */
  private readonly failures = new Map<string, unknown>();
  private readonly reported = new Set<string>();
  /** What stands for an owner's place, where its index does not do. */
  private labels = new WeakMap<Owner, string>();
  private keys = new WeakMap<Owner, KeyChain>();
  private keyedChildren = new WeakMap<Owner, KeyedChildren>();
  private hosts = new WeakMap<Owner, Owner>();
  private caught = new WeakSet<Owner>();
  /** Set when the current pass's output has to be discarded. */
  retry = false;

  startPass(): void {
    this.labels = new WeakMap();
    this.keys = new WeakMap();
    this.keyedChildren = new WeakMap();
    this.hosts = new WeakMap();
    this.caught = new WeakSet();
    this.retry = false;
  }

  /** The first portal failure recorded, if any. */
  get failure(): unknown {
    return this.failures.values().next().value;
  }

  keyed(owner: Owner, keys: KeyChain): void {
    this.keys.set(owner, keys);
  }

  /** Worked out only for a failure, so a successful render builds no strings. */
  private placeOf(owner: Owner): string {
    let place = '';
    for (let at: Owner | null = owner; at; at = at.parent) {
      const label = this.labels.get(at);
      if (label !== undefined) return label + place;
      const host = this.hosts.get(at);
      if (host) {
        return `${this.placeOf(at.parent!)}@(${this.placeOf(host)})${place}`;
      }
      place = this.segmentOf(at) + place;
    }
    return place;
  }

  /**
   * An owner's index among its siblings, or its keys and its index among the
   * siblings that share them, so that keyed rows may change order.
   */
  private segmentOf(owner: Owner): string {
    if (!this.keys.has(owner)) return `/${owner.ownedIndex}`;
    const parent = owner.parent!;
    let children = this.keyedChildren.get(parent);
    if (!children) {
      children = { scanned: 0, counts: new Map(), segments: new Map() };
      this.keyedChildren.set(parent, children);
    }
    // Each child is looked at once, however many of them ask.
    const { counts, segments } = children;
    for (; children.scanned <= owner.ownedIndex; children.scanned++) {
      const child = parent.owned![children.scanned];
      if (!child || !this.keys.has(child)) continue;
      const keys = this.keysOf(child);
      const nth = counts.get(keys) ?? 0;
      counts.set(keys, nth + 1);
      segments.set(child, `/${keys}#${nth}`);
    }
    return segments.get(owner)!;
  }

  private keysOf(owner: Owner): string {
    let text = '';
    for (let at = this.keys.get(owner); at; at = at.outer ?? undefined) {
      text += `[${typeof at.key}:${JSON.stringify(String(at.key))}]`;
    }
    return text;
  }

  /** The owner to render a writer's content under, at one of its hosts. */
  contentOwner(writer: Owner, host: Owner): Owner {
    const owner = new Owner(writer);
    this.hosts.set(owner, host);
    return owner;
  }

  /** Throw the portal failure an earlier pass gave `instance`, if any. */
  throwRecorded(instance: ComponentInstance): void {
    if (this.failures.size === 0) return;
    const place = this.placeOf(instance);
    if (this.failures.has(place)) throw this.failures.get(place);
  }

  /** Hand `error` to `instance`, which reports it only once over all passes. */
  accept(instance: ComponentInstance, error: unknown): boolean {
    if (isEndlessPortalContent(error)) return false;
    const place = this.placeOf(instance);
    this.caught.add(instance);
    this.labels.set(instance, `${place}f`);
    // The fallback's children take the indexes of the discarded ones.
    this.keyedChildren.delete(instance);
    const reported = this.reported.has(place);
    this.reported.add(place);
    return instance.boundary!(error, false, reported);
  }

  /**
   * Record a portal content failure against the nearest boundary of the first
   * of `owners` that has one not already showing its fallback.
   */
  capture(error: unknown, ...owners: Array<Owner | null>): boolean {
    if (isEndlessPortalContent(error)) return false;
    for (const owner of owners) {
      for (let current = owner; current; current = current.parent) {
        if (
          current instanceof ComponentInstance &&
          current.boundary &&
          !this.caught.has(current)
        ) {
          const place = this.placeOf(current);
          if (!this.failures.has(place)) this.failures.set(place, error);
          this.retry = true;
          return true;
        }
      }
    }
    return false;
  }
}

/**
 * Take back what a failed subtree added to the request's collected data besides
 * its markup: everything after the given counts. `hydrationData` is replaced
 * without changing in place, except the resource snapshots, which only grow.
 */
export function dropCollectedData(
  ctx: RenderContext,
  styles: number,
  deferredBoundaries: number,
  hydrationData: RenderContext['hydrationData'],
  snapshots: number
): void {
  ctx.hydrationData = hydrationData;
  dropResourceVerificationSnapshots(ctx, snapshots);
  ctx.deferredBoundaries.length = deferredBoundaries;
  if (ctx.ssrStyles.size === styles) return;
  for (const id of [...ctx.ssrStyles.keys()].slice(styles)) {
    ctx.ssrStyles.delete(id);
  }
}

/**
 * A pass repeats only for a failure that another one's fallback brought about,
 * so only a render that differs from pass to pass gets this far.
 */
const MAX_PASSES = 100;

/** Run `pass` until no portal content failure is left for a boundary to take. */
export function renderPasses<T>(
  ctx: RenderContext,
  pass: (boundaries: ServerBoundaries) => T
): T {
  const boundaries = new ServerBoundaries();
  const styles = ctx.ssrStyles.size;
  const deferred = ctx.deferredBoundaries.length;
  const { hydrationData, keyCounter } = ctx;
  const snapshots = countResourceVerificationSnapshots(ctx);
  const { nextHostId, nextWriteOrder } = ctx.ssrPortals;
  for (let count = 0; count < MAX_PASSES; count++) {
    boundaries.startPass();
    const result = pass(boundaries);
    if (!boundaries.retry) return result;
    dropCollectedData(ctx, styles, deferred, hydrationData, snapshots);
    ctx.keyCounter = keyCounter;
    ctx.ssrPortals = { slots: new Map(), nextHostId, nextWriteOrder };
  }
  throw boundaries.failure;
}
