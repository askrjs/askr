import { flushSync, getHeldBatchCount } from '../core/reactive/scheduler';
import { finishCommit } from './root-lifecycle';

/**
 * Render what a commit scheduled. A failure is reported for a mount, and for a
 * write by a handler or `batch()` during the commit, which would have been
 * reported like any handler's. Anything else is thrown to the caller.
 */
export function flushCommit(report: boolean, heldBefore: number): void {
  if (report || getHeldBatchCount() !== heldBefore) finishCommit(flushSync);
  else flushSync();
}
