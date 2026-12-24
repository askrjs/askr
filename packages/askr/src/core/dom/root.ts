/**
 * A root renders a value into a container element and owns everything it
 * renders.
 *
 * `prepare()` runs the render phase and returns work that is either
 * committed or discarded as a unit, so a caller updating several roots (a
 * navigation) can commit all of them or none. `render()` prepares and
 * commits in one step.
 */

import { rendersNestedPortals } from '../../common/portal';
import { clarifyRenderOverflow } from '../../common/render-depth';
import { reportUncaughtErrorLater } from '../../common/report-error';
import { Owner, getOwner, runWithOwner } from '../reactive/owner';
import { holdFlushes } from '../reactive/scheduler';
import { createRenderContext, domNodes, namespaceAt } from './nodes';
import { CommitMutationError, Pass } from './pass';
import { reconcileChildren } from './reconcile';
import { ROOT, collectDom, type RootNode } from './tree';
import {
  beginHydration,
  HydrationCursor,
  focusedElement,
  restoreFocus,
  syncChildren,
  type HydrationOptions,
} from './hydration';
import { EVENT_ROOT_CONTAINER, registerEventRoot } from './events';
import { installRenderUpdates } from './updates';
import { replaceChildrenOf } from './replace-children';

export interface PreparedRender {
  /** Apply reversible DOM operations while retaining rollback state. */
  apply(): void;
  /**
   * Finalize an applied render and run refs and lifecycle work. `onReleased`
   * runs in between: the outgoing content has been cleaned up by then.
   */
  publish(onReleased?: () => void): void;
  commit(): void;
  /** Undo applied operations and provisional render state. */
  rollback(): unknown[];
  /** Drop the prepared work; returns cleanup failures of provisional owners. */
  discard(): unknown[];
  /** A failed DOM write undid this commit; the previous content remains. */
  readonly aborted: boolean;
}

export interface Root {
  readonly node: RootNode;
  readonly owner: Owner;
  prepare(value: unknown): PreparedRender;
  render(value: unknown): void;
  /** Remove the rendered content and end every lifetime it owns. */
  dispose(): unknown[];
}

export interface RootOptions {
  /** Parent lifetime of the root's owner. */
  owner?: Owner | null;
  /** Existing child of the container that content is inserted before. */
  before?: Node | null;
  /** The first render adopts the container's server-rendered markup. */
  hydrate?: boolean;
  /** How the first hydrating render treats server markup. */
  hydrateOptions?: HydrationOptions;
}

export function createRoot(
  container: Element,
  options: RootOptions = {}
): Root {
  installRenderUpdates();
  const owner = new Owner(
    options.owner === undefined ? getOwner() : options.owner
  );
  owner.setContext(EVENT_ROOT_CONTAINER, container);
  const node: RootNode = {
    kind: ROOT,
    el: container,
    children: [],
    parent: null,
    key: undefined,
    tail: options.before ?? null,
  };
  let mounted = false;
  let hydrate = options.hydrate === true;
  let releaseEvents: (() => void) | null = null;

  function prepare(value: unknown): PreparedRender {
    const pass = new Pass();
    const fresh = !mounted;
    const tail = node.tail?.parentNode === container ? node.tail : null;
    if (fresh && hydrate) beginHydration(container);
    const cursor =
      fresh && hydrate
        ? new HydrationCursor(tail, undefined, {
            strict: false,
            ...options.hydrateOptions,
            root: container,
            nestedPortals: rendersNestedPortals(container),
          })
        : null;
    const ctx = createRenderContext(
      pass,
      owner,
      namespaceAt(node),
      cursor ? { cursor, container } : null
    );
    try {
      pass.run(() =>
        runWithOwner(owner, () => {
          if (!fresh) {
            reconcileChildren(ctx, node, value, false);
            return;
          }
          const children = reconcileChildren(ctx, node, value, true);
          // Portal hosts render once every writer has.
          cursor?.runDeferred();
          const adopting = ctx.hydrate !== null;
          // Content may move between elements, which takes the focus.
          const focused = adopting ? focusedElement(container) : null;
          pass.op(() => {
            const before =
              node.tail?.parentNode === container ? node.tail : null;
            const dom = children.flatMap((child) => collectDom(child));
            if (adopting) {
              const previous = node.children;
              pass.onReversibleCommit(() => {
                node.children = previous;
              });
              syncChildren(pass, container, dom, before, cursor ?? undefined);
              restoreFocus(focused);
              node.children = children;
              return;
            }
            const previousChildren = node.children;
            if (!before) {
              // A fresh root owns its container: it replaces what was there
              // (a loading placeholder, markup it is not hydrating).
              const replaced = Array.from(container.childNodes);
              pass.onReversibleCommit(() => {
                try {
                  restoreRootChildren(container, replaced);
                } finally {
                  node.children = previousChildren;
                }
              });
              try {
                replaceChildrenOf(container, dom);
              } catch (error) {
                if (error instanceof CommitMutationError) throw error;
                throw new CommitMutationError(error);
              }
              node.children = children;
              return;
            }
            const previous = Array.from(container.childNodes);
            pass.onReversibleCommit(() => {
              try {
                restoreRootChildren(container, previous);
              } finally {
                node.children = previousChildren;
              }
            });
            try {
              for (const item of dom) container.insertBefore(item, before);
            } catch (error) {
              if (error instanceof CommitMutationError) throw error;
              throw new CommitMutationError(error);
            }
            node.children = children;
          });
        })
      );
    } catch (error) {
      for (const failure of pass.discard()) reportUncaughtErrorLater(failure);
      throw clarifyRenderOverflow(error);
    }
    let settled = false;
    let phase: 'prepared' | 'applied' | 'published' | 'discarded' = 'prepared';
    let registeredEventsForPass = false;
    const apply = () => {
      if (settled || phase !== 'prepared') return;
      try {
        if (!releaseEvents) {
          releaseEvents = registerEventRoot(container);
          registeredEventsForPass = true;
        }
        pass.apply();
        phase = 'applied';
      } catch (error) {
        phase = 'discarded';
        settled = true;
        for (const failure of pass.discard()) {
          reportUncaughtErrorLater(failure);
        }
        if (registeredEventsForPass) {
          try {
            releaseEvents?.();
          } catch (cleanupError) {
            reportUncaughtErrorLater(cleanupError);
          }
          releaseEvents = null;
          registeredEventsForPass = false;
        }
        throw error;
      }
    };
    const publish = (onReleased?: () => void) => {
      if (settled) return;
      if (phase === 'prepared') apply();
      if (phase !== 'applied') {
        throw new Error('[Askr] Cannot publish a render that was not applied.');
      }
      settled = true;
      phase = 'published';
      // The content is in place: a render from a ref or a focus handler during
      // the publish replaces it and ends its lifetimes.
      mounted = true;
      hydrate = false;
      pass.publish(onReleased);
    };
    const rollback = () => {
      if (settled || phase === 'discarded') return [];
      settled = true;
      phase = 'discarded';
      const errors = pass.rollback();
      if (registeredEventsForPass) {
        try {
          releaseEvents?.();
        } catch (error) {
          errors.push(error);
        }
        releaseEvents = null;
        registeredEventsForPass = false;
      }
      return errors;
    };
    const discard = () => {
      if (settled || phase === 'discarded') return [];
      if (phase === 'applied') return rollback();
      settled = true;
      phase = 'discarded';
      return pass.discard();
    };
    return {
      apply,
      publish,
      commit() {
        apply();
        publish();
      },
      rollback,
      discard,
      get aborted() {
        return pass.commitAborted;
      },
    };
  }

  return {
    node,
    owner,
    prepare,
    render(value) {
      prepare(value).commit();
    },
    dispose() {
      const errors: unknown[] = [];
      // Removing a focused element runs its blur handler, which must not
      // render content that is being disposed.
      holdFlushes(() => {
        for (const child of node.children) {
          for (const dom of collectDom(child)) dom.parentNode?.removeChild(dom);
          domNodes.release(child, errors);
        }
        node.children = [];
        mounted = false;
        owner.dispose(errors);
      });
      releaseEvents?.();
      releaseEvents = null;
      return errors;
    },
  };
}

function restoreRootChildren(
  container: Element,
  previous: readonly Node[]
): void {
  for (let index = 0; index < previous.length; index += 1) {
    const current = container.childNodes[index] ?? null;
    if (current !== previous[index]) {
      container.insertBefore(previous[index], current);
    }
  }
  while (container.childNodes.length > previous.length) {
    container.removeChild(container.lastChild!);
  }
}
