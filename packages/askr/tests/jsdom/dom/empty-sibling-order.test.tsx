import { describe, expect, it } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

const ROWS = 12;

describe('sibling components filling in on their own', () => {
  it('should keep document order however they empty and fill', () => {
    const { container, cleanup } = createTestContainer();
    const shown: Array<(value: boolean) => void> = [];

    function Row({ id }: { id: number }) {
      const [on, setOn] = state(false);
      shown[id] = setOn;
      // Two nodes, so a row's end differs from its start.
      return on() ? (
        <>
          <li>{`${id}a`}</li>
          <li>{`${id}b`}</li>
        </>
      ) : null;
    }
    function Group({ from, to }: { from: number; to: number }) {
      return (
        <>
          {Array.from({ length: to - from }, (_, i) => (
            <Row key={from + i} id={from + i} />
          ))}
        </>
      );
    }

    try {
      createIsland({
        root: container,
        component: () => (
          <ul>
            <li>first</li>
            <Group from={0} to={4} />
            <Group from={4} to={8} />
            <li>middle</li>
            <Group from={8} to={ROWS} />
          </ul>
        ),
      });
      flushScheduler();

      const visible = Array.from({ length: ROWS }, () => false);
      const expected = () => {
        const rows = (from: number, to: number) =>
          visible
            .slice(from, to)
            .flatMap((on, i) => (on ? [`${from + i}a`, `${from + i}b`] : []));
        return ['first', ...rows(0, 8), 'middle', ...rows(8, ROWS)];
      };
      let seed = 7;
      const next = (limit: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % limit;
      };

      for (let step = 0; step < 300; step++) {
        const changes = 1 + next(5);
        for (let change = 0; change < changes; change++) {
          const id = next(ROWS);
          visible[id] = !visible[id];
          shown[id](visible[id]);
        }
        flushScheduler();
        expect(
          Array.from(container.querySelectorAll('li'), (li) => li.textContent)
        ).toEqual(expected());
      }
    } finally {
      cleanupApp(container);
      cleanup();
    }
  });
});
