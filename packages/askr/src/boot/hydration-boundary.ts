import { clarifyRenderOverflow } from '../common/render-depth';
import { reportUncaughtErrorLater } from '../common/report-error';
import { domNodes } from '../core/dom/nodes';
import {
  dormantHostFor,
  activateDormantHost,
  settleHeldContent,
} from '../core/dom/node-hydration';
import { Pass } from '../core/dom/pass';
import { ROOT, type Parent } from '../core/dom/tree';
import { getHeldBatchCount } from '../core/reactive/scheduler';
import { getAppRoot, whileCommitting } from './root-lifecycle';
import { flushCommit } from './flush-commit';

export function activateHydrationBoundary(
  rootElement: Element,
  boundary: Element
): boolean {
  const app = getAppRoot(rootElement);
  if (!app || !rootElement.contains(boundary)) return false;
  const host = dormantHostFor(boundary);
  if (!host) return false;
  let parent: Parent | null = host.parent;
  while (parent && parent.kind !== ROOT) parent = parent.parent;
  if (parent !== app.root.node) return false;

  const pass = new Pass();
  try {
    pass.run(() => activateDormantHost(pass, host, domNodes));
  } catch (error) {
    for (const failure of pass.discard()) reportUncaughtErrorLater(failure);
    throw clarifyRenderOverflow(error);
  }
  const heldBefore = getHeldBatchCount();
  whileCommitting(app, true, () => {
    pass.commit();
    settleHeldContent(rootElement);
    // Activation is routed boot work, but its callers take a throw as a failed
    // activation, so only a write during the commit is reported.
    flushCommit(false, heldBefore);
  });
  return true;
}
