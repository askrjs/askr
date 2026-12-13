import type { JSX } from '@askrjs/askr/jsx-runtime';
import { getSignal, state } from '@askrjs/askr';
import { For, type ForProps } from '@askrjs/askr/control';
import { watch } from '@askrjs/askr/resources';
import { motionSurface } from './lifecycle';
import { measure, move } from './layout';
import { motionStyle } from './timing';

type Key = string | number;
type Row<T> = {
  key: Key;
  item: T;
  leaving: boolean;
  host: { node: HTMLElement | null };
};

export type MotionListProps<T> = Pick<
  ForProps<T>,
  'each' | 'children' | 'fallback'
> & {
  by: (item: T, index: number) => Key;
  as?: 'div' | 'ul' | 'ol';
};

function clearDeparture(node: HTMLElement) {
  for (const name of ['position', 'left', 'top', 'width', 'height'])
    node.style.removeProperty(name);
}

function MotionRow<T>({
  row,
  tag: Tag,
  children,
  done,
}: {
  row: Row<T>;
  tag: 'div' | 'li';
  children: unknown;
  done: () => void;
}) {
  const motion = motionSurface(!row.leaving);
  // A reversal before first paint may have no finite effects. Observe the
  // resulting mount state, then let the parent commit its new key set first.
  watch(
    () => motion.mounted,
    (mounted) => {
      if (!mounted) queueMicrotask(done);
    }
  );
  const attrs = {
    'data-slot': 'motion-row',
    ref: (node: HTMLElement | null) => {
      row.host.node = node;
    },
  };
  motion.bind(attrs);
  return <Tag {...attrs}>{children}</Tag>;
}

export function MotionList<T>(
  props: Omit<MotionListProps<T>, 'each'> & {
    each: () => readonly T[] | null | undefined;
  }
): JSX.Element;
export function MotionList<T>(props: MotionListProps<T>): JSX.Element;
export function MotionList<T>({
  each,
  by,
  as: Tag = 'div',
  children,
  fallback,
}: MotionListProps<T>) {
  const signal = getSignal();
  const committed = state({ rows: new Map<Key, Row<T>>() })();
  const revision = state(0);
  revision();
  const items = (typeof each === 'function' ? each() : each) ?? [];
  const next = new Map<Key, Row<T>>();
  items.forEach((item, index) => {
    const key = by(item, index);
    if ((typeof key !== 'string' && typeof key !== 'number') || next.has(key))
      throw new TypeError('MotionList requires unique string or number keys');
    next.set(key, {
      key,
      item,
      leaving: false,
      host: committed.rows.get(key)?.host ?? { node: null },
    });
  });
  const previous = committed.rows;
  const keys = [...previous.values()]
    .filter((row) => !row.leaving)
    .map((row) => row.key);
  const changed =
    keys.length !== next.size ||
    [...next.keys()].some((key, i) => key !== keys[i]);
  const nodes: HTMLElement[] = [];
  for (const row of previous.values()) {
    if (row.host.node && changed) nodes.push(row.host.node);
    if (!next.has(row.key) && row.host.node && motionStyle(row.host.node))
      next.set(row.key, { ...row, leaving: true });
  }
  const first = nodes[0];
  const boxes =
    first && motionStyle(first)
      ? measure(nodes)
      : new Map<HTMLElement, DOMRect>();
  const parent = first?.parentElement;
  const origin = boxes.size && parent ? parent.getBoundingClientRect() : null;
  const focused = parent?.ownerDocument.activeElement as HTMLElement | null;
  const restore = focused && parent?.contains(focused);
  watch(
    () => next,
    () => {
      committed.rows = next;
      if (!origin || !parent) {
        for (const row of next.values()) {
          if (!row.leaving && previous.get(row.key)?.leaving && row.host.node)
            clearDeparture(row.host.node);
        }
        return;
      }
      const left = origin.left + parent.clientLeft - parent.scrollLeft;
      const top = origin.top + parent.clientTop - parent.scrollTop;
      for (const row of next.values()) {
        const node = row.host.node;
        const rect = node && boxes.get(node);
        if (!node || !rect) continue;
        if (row.leaving && !previous.get(row.key)?.leaving) {
          Object.assign(node.style, {
            position: 'absolute',
            left: rect.left - left + 'px',
            top: rect.top - top + 'px',
            width: rect.width + 'px',
            height: rect.height + 'px',
          });
        } else if (!row.leaving && previous.get(row.key)?.leaving) {
          clearDeparture(node);
        }
      }
      move(boxes, signal);
      if (
        restore &&
        focused.isConnected &&
        !focused.closest('[inert]') &&
        focused.ownerDocument.activeElement !== focused
      )
        focused.focus({ preventScroll: true });
    }
  );
  return (
    <Tag data-slot="motion-list">
      <For each={[...next.values()]} by={(row) => row.key} fallback={fallback}>
        {(row, index) => (
          <MotionRow
            row={row}
            tag={Tag === 'div' ? 'div' : 'li'}
            done={() => {
              if (committed.rows.get(row.key)?.leaving && !signal.aborted) {
                committed.rows.delete(row.key);
                revision.set(revision() + 1);
              }
            }}
          >
            {children(row.item, index)}
          </MotionRow>
        )}
      </For>
    </Tag>
  );
}
