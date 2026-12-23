import { describe, expect, it } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('an input whose type and value change together', () => {
  it.each([
    ['number', '12', 'text', 'hello'],
    ['date', '2026-01-02', 'text', 'abc'],
    ['range', '50', 'text', 'zzz'],
    ['color', '#000000', 'text', 'x@y.z'],
    ['text', 'abc', 'number', '5'],
  ])(
    'should keep the value when %s "%s" becomes %s "%s"',
    (fromType, fromValue, toType, toValue) => {
      const { container, cleanup } = createTestContainer();
      let change!: () => void;
      try {
        createIsland({
          root: container,
          component: () => {
            const [field, setField] = state({
              type: fromType,
              value: fromValue,
            });
            change = () => setField({ type: toType, value: toValue });
            // `value` is written first on purpose.
            return <input value={field().value} type={field().type} />;
          },
        });
        flushScheduler();
        const input = container.querySelector('input')!;
        expect(input.value).toBe(fromValue);

        change();
        flushScheduler();

        expect(input.type).toBe(toType);
        expect(input.value).toBe(toValue);
      } finally {
        cleanupApp(container);
        cleanup();
      }
    }
  );
});
