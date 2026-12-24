/**
 * Error boundaries. A component instance becomes a boundary by setting
 * `boundary`: a handler that accepts an error (returning true) and makes the
 * instance render its fallback on its next render.
 */

import { clarifyRenderOverflow } from '../../common/render-depth';
import type { Owner } from '../reactive/owner';
import { ComponentInstance } from './instance';

const errorOrigins = new WeakMap<object, Owner>();

/**
 * Boundaries that only hand a render failure on to another owner chain (a
 * portal layer), each with the owner it renders in (the portal's host). Delivery
 * walks past them: they are never where an error ends.
 */
const relays = new WeakMap<Owner, Owner | null>();

/**
 * Make `instance` hand failures thrown while rendering below it to the
 * boundaries of `source`. When none accepts, the error goes on up the render
 * stack as if `instance` were not there; an update that has no such stack tries
 * the boundaries of `host`.
 */
export function relayErrors(
  instance: ComponentInstance,
  source: Owner | null,
  host: Owner | null,
  onAccepted: () => void,
  onRefused: () => void
): void {
  relays.set(instance, host);
  instance.boundary = (error) => {
    // The host's boundaries are left to the render stack this error is on.
    if (!deliver(source, error, true, false)) {
      onRefused();
      return false;
    }
    onAccepted();
    return true;
  };
}

/**
 * Where a failed update of `instance` is delivered: from the owner above it,
 * or from a relay itself, so that its host's boundaries are tried.
 */
export function updateErrorOwner(instance: ComponentInstance): Owner | null {
  return relays.has(instance) ? instance : instance.parent;
}

/** Remember the logical owner where an error first escaped rendering. */
export function noteErrorOrigin(owner: Owner | null, error: unknown): void {
  if (
    !owner ||
    (typeof error !== 'object' && typeof error !== 'function') ||
    error === null
  )
    return;
  try {
    if (!errorOrigins.has(error)) errorOrigins.set(error, owner);
  } catch {
    // Out of stack near an overflow; a shallower frame records an origin.
  }
}

/**
 * Deliver `error` to the nearest boundary at or above `owner` and schedule it
 * to re-render. Returns false when no boundary accepted it.
 */
export function deliverToBoundary(
  owner: Owner | null,
  error: unknown
): boolean {
  return deliver(owner, error, false, true);
}

/**
 * `relayed` marks a failure of portal content, which a host's boundary may get
 * from several writers before it renders its fallback. `tryHosts` also tries the
 * boundaries around the hosts of the portals that `owner` is in.
 */
function deliver(
  owner: Owner | null,
  error: unknown,
  relayed: boolean,
  tryHosts: boolean
): boolean {
  let hosts: Owner[] | null = null;
  for (let o = owner; o; o = o.parent) {
    if (o instanceof ComponentInstance && o.boundary && !o.disposed) {
      if (relays.has(o)) {
        const host = relays.get(o);
        // The host has left and its content is about to follow: the failure
        // goes with it, as that of any removed component does.
        if (host?.disposed) return true;
        if (host && tryHosts) (hosts ??= []).push(host);
        continue;
      }
      if (o.boundary(error, relayed)) {
        o.computation.invalidate();
        return true;
      }
    }
  }
  // No boundary of the writer took it: those around the portal's host may,
  // the innermost portal's first.
  for (const host of hosts ?? []) {
    if (deliver(host, error, true, true)) return true;
  }
  return false;
}

/** Deliver `error` to a boundary, or throw it to the caller. */
export function routeError(owner: Owner | null, error: unknown): void {
  const origin =
    error !== null && (typeof error === 'object' || typeof error === 'function')
      ? errorOrigins.get(error)
      : undefined;
  if (origin && deliverToBoundary(origin, error)) return;
  if (!deliverToBoundary(owner, error)) throw error;
}

/**
 * `caught`, or a `RenderDepthError` when it is a stack overflow. The new error
 * inherits the origin recorded on `caught` so routing still starts where the
 * overflow first escaped. This runs near an exhausted stack, so carrying the
 * origin is best-effort: the cheap lookup runs first, and if recording fails
 * the converted error is still returned without an origin.
 */
export function clarifyRenderError(caught: unknown): unknown {
  let origin: Owner | undefined;
  try {
    origin =
      caught !== null && typeof caught === 'object'
        ? errorOrigins.get(caught)
        : undefined;
  } catch {
    origin = undefined;
  }
  const error = clarifyRenderOverflow(caught);
  if (error !== caught && origin) {
    try {
      errorOrigins.set(error as object, origin);
    } catch {
      // Out of stack; the converted error keeps no origin.
    }
  }
  return error;
}
