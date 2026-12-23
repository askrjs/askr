import type { Collection } from '@askrjs/askr/foundations/structures';
import { isDisabledByFieldset } from '../composite-order';
import { getCompositeItemFocusTracker } from './composite';

export function repairFocusForDisabledItem<
  TMetadata extends { disabled: boolean; index: number },
>(options: {
  collection: Collection<HTMLElement, TMetadata>;
  current?: boolean;
  disabled: boolean;
  index: number;
  loop: boolean;
  node: HTMLElement | null;
  setCurrentIndex: (index: number) => void;
}) {
  const { collection, current, disabled, index, loop, node, setCurrentIndex } =
    options;

  if (!node) {
    return;
  }

  const tracker = getCompositeItemFocusTracker(node);
  const becameDisabled = disabled && !tracker.disabled;
  const moved = tracker.index !== undefined && tracker.index !== index;
  tracker.index = index;
  tracker.disabled = disabled;

  // A retained focused node does not fire focus again when its index changes.
  if (moved && !disabled && node.ownerDocument.activeElement === node) {
    queueMicrotask(() => {
      if (
        tracker.index === index &&
        !tracker.disabled &&
        node.ownerDocument.activeElement === node
      )
        setCurrentIndex(index);
    });
  }

  if (
    !becameDisabled ||
    (!tracker.focused && !current) ||
    tracker.repairQueued
  ) {
    return;
  }

  tracker.repairQueued = true;
  queueMicrotask(() => {
    tracker.repairQueued = false;

    if (!tracker.disabled) {
      return;
    }

    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement &&
      activeElement !== node &&
      activeElement !== document.body &&
      activeElement.isConnected
    ) {
      tracker.focused = false;
      return;
    }

    const items = collection
      .items()
      .filter((item) => !isDisabledByFieldset(item.node) || item.node === node)
      .sort((left, right) => left.metadata.index - right.metadata.index);
    const currentPosition = items.findIndex(
      (item) => item.metadata.index === index
    );
    const following = items
      .slice(currentPosition + 1)
      .find((item) => !item.metadata.disabled);
    const wrapped = loop
      ? items
          .slice(0, Math.max(currentPosition, 0))
          .find((item) => !item.metadata.disabled)
      : undefined;
    const preceding = !loop
      ? items
          .slice(0, Math.max(currentPosition, 0))
          .reverse()
          .find((item) => !item.metadata.disabled)
      : undefined;
    const target = following ?? wrapped ?? preceding;

    tracker.focused = false;

    if (!target?.node.isConnected) {
      if (
        activeElement instanceof HTMLElement &&
        activeElement.hasAttribute('disabled')
      ) {
        activeElement.blur();
      }
      return;
    }

    setCurrentIndex(target.metadata.index);
    target.node.focus();
  });
}
