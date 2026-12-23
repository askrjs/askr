/**
 * What the migration runner shares with the adapters. It imports no Node module, so that the
 * migrations entry point needs none.
 */
import type { SqlQuery } from "./sql";

/**
 * An adapter's read that does not wait for its turn, for a runner that only needs to learn
 * whether there is anything to lock for. Waiting there would ignore its limit and its signal.
 */
export const UNQUEUED_READ = Symbol.for("@askrjs/orm.unqueued-read");

export interface UnqueuedReader {
  [UNQUEUED_READ]?(query: SqlQuery): unknown[] | undefined;
}

/** Refuses a limit that would be silently ignored or never reached. */
export function assertLockTimeout(lockTimeoutMs: number | undefined): void {
  if (lockTimeoutMs === undefined) return;
  if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 0)
    throw new RangeError("lockTimeoutMs must be a finite number of milliseconds, zero or more.");
}
