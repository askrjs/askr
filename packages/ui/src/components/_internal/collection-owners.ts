import { getSignal } from '@askrjs/askr';

const owners = new WeakMap<object, Set<AbortSignal>>();

/**
 * The collection stored under `id`, creating one when there is none. A server
 * render registers no nodes and its components are never aborted, so nothing
 * is stored there.
 */
export function storedCollection<T>(
  collections: Map<string, T>,
  id: string,
  create: () => T
): T {
  let collection = collections.get(id);
  if (collection === undefined) {
    collection = create();
    if (typeof document !== 'undefined') collections.set(id, collection);
  }
  return collection;
}

/**
 * Ties a stored collection to the rendering component, so that it is forgotten
 * once every component that owns it is gone.
 */
export function ownCollection<T extends object>(
  collections: Map<string, T>,
  id: string,
  collection: T
): T {
  const signal = getSignal();
  const holders = owners.get(collection) ?? new Set<AbortSignal>();
  if (holders.has(signal)) return collection;
  owners.set(collection, holders.add(signal));
  signal.addEventListener(
    'abort',
    () => {
      holders.delete(signal);
      if (holders.size === 0 && collections.get(id) === collection) {
        collections.delete(id);
      }
    },
    { once: true }
  );
  return collection;
}
