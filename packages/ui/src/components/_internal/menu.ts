import { getSignal, state } from '@askrjs/askr';
import { createCollection } from '@askrjs/askr/foundations/structures';
import {
  compositeOrderRevision,
  isDisabledByFieldset,
  scheduleCompositeOrder,
  setCompositeOrderHandle,
  type CompositeOrderHandle,
} from './composite-order';
import { ownCollection, storedCollection } from './collection-owners';
import { extractTextContent } from './jsx';

export type MenuItemMetadata = {
  index: number;
  setSize?: number;
  disabled: boolean;
  value?: string;
  text: string;
};

export type MenuCollectionMetadata = {
  index: number;
  setSize?: number;
  disabled: boolean;
  value?: string;
  text?: string;
};

const menuCollections = new Map<
  string,
  ReturnType<typeof createCollection<HTMLElement, MenuCollectionMetadata>>
>();
const menuCollectionRegistrations = new Map<
  string | object,
  {
    collection: ReturnType<
      typeof createCollection<HTMLElement, MenuCollectionMetadata>
    >;
    metadata: MenuCollectionMetadata;
    node: HTMLElement;
    owner?: object;
    unregister: () => void;
  }
>();
const menuCollectionObservers = new WeakMap<
  ReturnType<typeof createCollection<HTMLElement, MenuCollectionMetadata>>,
  Map<
    AbortSignal,
    {
      mode: 'count' | 'full';
      notify: () => void;
      queued: boolean;
      snapshot: { revision: number; items: MenuCollectionMetadata[] };
    }
  >
>();

/** A `<fieldset>` can disable an item's node without the item knowing. */
function isItemDisabled(item: {
  node: HTMLElement;
  metadata: MenuCollectionMetadata;
}): boolean {
  return item.metadata.disabled || isDisabledByFieldset(item.node);
}

function getMenuCollectionSnapshot(
  collection: ReturnType<
    typeof createCollection<HTMLElement, MenuCollectionMetadata>
  >
) {
  return {
    revision: compositeOrderRevision(collection),
    items: collection
      .items()
      .map((item) =>
        isItemDisabled(item) === item.metadata.disabled
          ? item.metadata
          : { ...item.metadata, disabled: true }
      )
      .sort((left, right) => left.index - right.index),
  };
}

function isSameMenuCollectionSnapshot(
  left: ReturnType<typeof getMenuCollectionSnapshot>,
  right: ReturnType<typeof getMenuCollectionSnapshot>
) {
  return (
    left.revision === right.revision &&
    left.items.length === right.items.length &&
    left.items.every((item, index) =>
      isSameMenuCollectionMetadata(item, right.items[index]!)
    )
  );
}

function menuCollectionSnapshotCount(
  snapshot: ReturnType<typeof getMenuCollectionSnapshot>
) {
  return snapshot.items.reduce(
    (count, item) => Math.max(count, item.setSize ?? item.index + 1),
    0
  );
}

function notifyMenuCollectionObservers(
  collection: ReturnType<
    typeof createCollection<HTMLElement, MenuCollectionMetadata>
  >
) {
  for (const observer of menuCollectionObservers.get(collection)?.values() ??
    []) {
    observer.notify();
  }
}

function schedulePageOrder(
  collection: ReturnType<
    typeof createCollection<HTMLElement, MenuCollectionMetadata>
  >
) {
  scheduleCompositeOrder(collection, () =>
    notifyMenuCollectionObservers(collection)
  );
}

export function getMenuCollection(id: string) {
  return storedCollection(menuCollections, id, () =>
    createCollection<HTMLElement, MenuCollectionMetadata>()
  );
}

export function observeMenuCollection(
  id: string,
  mode: 'count' | 'full' = 'full'
) {
  const collection = ownCollection(menuCollections, id, getMenuCollection(id));
  const version = state(0);
  version();
  const signal = getSignal();
  const observers = menuCollectionObservers.get(collection) ?? new Map();
  const existing = observers.get(signal);

  if (existing) {
    existing.mode = mode;
    existing.snapshot = getMenuCollectionSnapshot(collection);
  }

  if (!observers.has(signal)) {
    const observer = {
      mode,
      queued: false,
      snapshot: getMenuCollectionSnapshot(collection),
      notify: () => {},
    };
    observer.notify = () => {
      if (observer.queued) {
        return;
      }

      observer.queued = true;
      queueMicrotask(() => {
        observer.queued = false;

        if (signal.aborted) {
          return;
        }

        const nextSnapshot = getMenuCollectionSnapshot(collection);

        // Virtual windows replace their mounted nodes on every scroll. For
        // ordinary items a reorder can change keyboard targets at equal count.
        const unchanged =
          observer.mode === 'count' &&
          nextSnapshot.items.some((item) => item.setSize !== undefined)
            ? menuCollectionSnapshotCount(observer.snapshot) ===
              menuCollectionSnapshotCount(nextSnapshot)
            : isSameMenuCollectionSnapshot(observer.snapshot, nextSnapshot);

        if (unchanged) {
          return;
        }

        observer.snapshot = nextSnapshot;
        version.set((current) => current + 1);
      });
    };
    observers.set(signal, observer);
    menuCollectionObservers.set(collection, observers);
    signal.addEventListener(
      'abort',
      () => {
        observers.delete(signal);

        if (observers.size === 0) {
          menuCollectionObservers.delete(collection);
        }
      },
      { once: true }
    );
  }

  return collection;
}

export function observeMenuCollectionCount(id: string) {
  return observeMenuCollection(id, 'count');
}

function isSameMenuCollectionMetadata(
  left: MenuCollectionMetadata,
  right: MenuCollectionMetadata
) {
  return (
    left.index === right.index &&
    left.setSize === right.setSize &&
    left.disabled === right.disabled &&
    left.value === right.value &&
    left.text === right.text
  );
}

export function getMenuCollectionItems(
  collection: ReturnType<
    typeof createCollection<HTMLElement, MenuCollectionMetadata>
  >
): MenuItemMetadata[] {
  return collection
    .items()
    .map((item) => ({
      index: item.metadata.index,
      setSize: item.metadata.setSize,
      disabled: isItemDisabled(item),
      value: item.metadata.value,
      text: item.metadata.text ?? '',
    }))
    .sort((left, right) => left.index - right.index);
}

export function resolveMenuItemText(
  children: unknown,
  textValue?: string
): string {
  return typeof textValue === 'string'
    ? textValue
    : extractTextContent(children).trim();
}

export function firstEnabledIndex(
  items: Array<{ index: number; disabled: boolean }>
): number {
  return items.find((item) => !item.disabled)?.index ?? 0;
}

export function registerCollectionNode(
  key: string | object,
  collection: ReturnType<
    typeof createCollection<HTMLElement, MenuCollectionMetadata>
  >,
  node: HTMLElement | null,
  metadata: MenuCollectionMetadata,
  owner?: object,
  order?: CompositeOrderHandle
) {
  const existing = menuCollectionRegistrations.get(key);

  if (!node) {
    if (owner && existing?.owner !== owner) {
      return;
    }
    existing?.unregister();
    menuCollectionRegistrations.delete(key);
    if (existing) {
      notifyMenuCollectionObservers(existing.collection);
      schedulePageOrder(existing.collection);
    }
    return Boolean(existing);
  }

  const metadataChanged =
    !existing || !isSameMenuCollectionMetadata(existing.metadata, metadata);

  if (
    existing &&
    existing.collection === collection &&
    existing.node === node &&
    !metadataChanged
  ) {
    existing.owner = owner;
    setCompositeOrderHandle(existing.metadata, order);
    // The node can have moved without its metadata changing.
    schedulePageOrder(collection);
    return false;
  }

  existing?.unregister();
  setCompositeOrderHandle(metadata, order);
  schedulePageOrder(collection);
  menuCollectionRegistrations.set(key, {
    collection,
    metadata,
    node,
    owner,
    unregister: collection.register(node, metadata),
  });
  notifyMenuCollectionObservers(collection);
  return true;
}
