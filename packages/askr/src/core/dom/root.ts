import { rendersNestedPortals } from '../../common/portal';
import {
  beginHydration,
  focusedElement,
  HydrationCursor,
  restoreFocus,
  syncChildren,
  type HydrationOptions,
} from './hydration';
import { hydrationDriver } from './node-hydration';
import {
  createRootCore,
  type Root,
  type RootOptions as CoreRootOptions,
} from './root-core';

export type { Root, PreparedRender } from './root-core';

export interface RootOptions extends CoreRootOptions {
  hydrate?: boolean;
  hydrateOptions?: HydrationOptions;
}

export function createRoot(
  container: Element,
  options: RootOptions = {}
): Root {
  return createRootCore(
    container,
    options,
    options.hydrate
      ? {
          begin(element, tail) {
            beginHydration(element);
            const cursor = new HydrationCursor(tail, undefined, {
              strict: false,
              ...options.hydrateOptions,
              root: element,
              nestedPortals: rendersNestedPortals(element),
            });
            return { cursor, container: element, driver: hydrationDriver };
          },
          prepareCommit(element, cursor) {
            const focused = focusedElement(element);
            return (pass, nodes, before) => {
              syncChildren(pass, element, nodes, before, cursor);
              restoreFocus(focused);
            };
          },
        }
      : undefined
  );
}
