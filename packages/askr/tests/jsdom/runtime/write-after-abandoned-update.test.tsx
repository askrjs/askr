import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { derive, state } from '../../../src';
import { cleanupApp, createIsland } from '../../../src/boot';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('writes after an update was abandoned', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => ({ container, cleanup } = createTestContainer()));
  afterEach(() => {
    cleanupApp(container);
    cleanup();
  });

  it('should render again after a derived comparison threw', () => {
    let set!: (value: number) => void;
    let broken = false;
    function App() {
      const count = state(0);
      set = count.set;
      const shown = derive(() => count(), {
        equals: (a, b) => {
          if (broken) throw new Error('comparison failed');
          return a === b;
        },
      });
      return <p>{shown()}</p>;
    }
    createIsland({ root: container, component: App });
    flushScheduler();

    broken = true;
    set(1);
    expect(() => flushScheduler()).toThrow('comparison failed');
    broken = false;
    set(2);
    flushScheduler();
    expect(container.textContent).toBe('2');
  });

  it('should render again after the flush limit dropped a component with a derived value', () => {
    let setOther!: (value: number) => void;
    let start!: () => void;
    let looping = true;
    function App() {
      const step = state(0);
      const other = state(0);
      setOther = other.set;
      start = () => step.set(1);
      const derived = derive(() => other());
      const current = step();
      return (
        <p
          ref={() => {
            if (current === 0 || !looping) return;
            step.set(current + 1);
            // Leave the derived value stale when the component is dropped.
            if (current >= 50) other.set(current);
          }}
        >
          {`${current}:${derived()}`}
        </p>
      );
    }
    createIsland({ root: container, component: App });
    flushScheduler();
    start();
    expect(() => flushScheduler()).toThrow('exceeded MAX_FLUSH_DEPTH (50)');

    looping = false;
    setOther(1000);
    flushScheduler();
    expect(container.textContent).toMatch(/:1000$/);
  });
});
