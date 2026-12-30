import { createAppRenderRuntime } from '../common/app-render-runtime';
import type { Root } from '../core/dom/root-core';
import { getHeldBatchCount } from '../core/reactive/scheduler';
import {
  assertDataRuntimeActive,
  findDataRuntimeState,
  getDefaultDataRuntime,
} from '../data/data-runtime';
import type { DataRuntime } from '../data/types';
import { getSessionAuthState } from '../router/session-auth-state';
import { isSessionDataRuntime } from './session-auth-runtime';
import { getAppRoot } from './root-lifecycle';
import { resolveRootElement } from './root-element';
import { flushCommit } from './flush-commit';

/** Replace a mounted app's data owner without replacing its component lifetime. */
export function replaceDataRuntime(
  root: Element | string,
  next: DataRuntime
): void {
  const rootElement = resolveRootElement(root);
  const app = rootElement ? getAppRoot(rootElement) : undefined;
  if (!app)
    throw new Error('[Askr] replaceDataRuntime requires a mounted app root.');
  if (
    getSessionAuthState(app.appRuntime?.routeAuth) &&
    !isSessionDataRuntime(next)
  ) {
    throw new TypeError('[Askr] Session auth owns its data runtime.');
  }
  const state = findDataRuntimeState(next);
  if (!state)
    throw new Error(
      '[Askr] data runtime was not created by createDataRuntime().'
    );
  assertDataRuntimeActive(state);
  const previous = app.appRuntime;
  if ((previous?.dataRuntime ?? getDefaultDataRuntime()) === next) return;
  app.appRuntime = previous
    ? { ...previous, owner: {}, dataRuntime: next }
    : createAppRenderRuntime({ dataRuntime: next });
  let prepared: ReturnType<Root['prepare']> | undefined;
  try {
    prepared = app.root.prepare(app.view());
    prepared.apply();
  } catch (error) {
    app.appRuntime = previous;
    throw error;
  }
  const heldBefore = getHeldBatchCount();
  try {
    prepared.publish();
  } catch (error) {
    if (prepared.aborted) app.appRuntime = previous;
    throw error;
  }
  flushCommit(app.routed, heldBefore);
}
