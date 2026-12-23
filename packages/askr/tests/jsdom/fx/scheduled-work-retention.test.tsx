import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vite-plus/test';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { task } from '@askrjs/askr/resources';
import { scheduleIdle, scheduleRetry, scheduleTimeout } from '@askrjs/askr/fx';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;

const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('scheduled work retention', () => {
  it.each([
    [
      'scheduleTimeout',
      (work: () => void): void => void scheduleTimeout(0, work),
    ],
    ['scheduleIdle', (work: () => void): void => void scheduleIdle(work)],
    [
      'scheduleRetry',
      (work: () => void): void =>
        void scheduleRetry(async () => work(), { delayMs: 0 }),
    ],
  ] as const)(
    'should release what %s captured once it has run',
    async (_name, schedule) => {
      const { container, cleanup } = createTestContainer();
      let captured: WeakRef<object> | undefined;
      let ran = 0;
      try {
        createIsland({
          root: container,
          component: () => {
            task(() => {
              const payload = { large: Array.from({ length: 1000 }, () => 0) };
              captured = new WeakRef(payload);
              schedule(() => {
                if (payload.large) ran += 1;
              });
            });
            return <div>mounted</div>;
          },
        });
        flushScheduler();
        for (let i = 0; i < 20 && ran === 0; i++) await wait();
        expect(ran).toBe(1);
        await wait();
        collect();

        expect(captured!.deref()).toBeUndefined();
      } finally {
        cleanupApp(container);
        cleanup();
      }
    }
  );
});
