import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from 'vite-plus/test';
import {
  DefaultPortal,
  _resetDefaultPortal,
} from '../../../src/foundations/structures/portal';
import { state } from '../../../src/index';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';

describe('DefaultPortal inventory', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    const r = createTestContainer();
    container = r.container;
    cleanup = r.cleanup;
    _resetDefaultPortal();
  });

  afterEach(() => {
    cleanup();
    _resetDefaultPortal();
  });

  it('should expose a render method', () => {
    expect(typeof DefaultPortal.render).toBe('function');
  });

  it('should retain writes before the host has mounted', () => {
    DefaultPortal.render({ children: 'Early' });
    flushScheduler();

    createIsland({
      root: container,
      component: () => <div>{'App'}</div>,
    });
    flushScheduler();
    expect(container.textContent).toBe('AppEarly');
  });

  it('should update one persistent imperative writer entry in place', () => {
    DefaultPortal.render({ children: <button>{'First'}</button> });
    createIsland({
      root: container,
      component: () => (
        <>
          <div>{'App'}</div>
          <DefaultPortal />
        </>
      ),
    });
    flushScheduler();
    const button = container.querySelector('button');
    expect(button?.textContent).toBe('First');

    DefaultPortal.render({ children: <button>{'Second'}</button> });
    flushScheduler();

    expect(container.querySelector('button')).toBe(button);
    expect(button?.textContent).toBe('Second');
  });

  it('should render written content without requiring an explicit rerender', () => {
    const App = () => {
      const tick = state(0);
      return (
        <button onClick={() => tick.set(tick() + 1)}>{`tick=${tick()}`}</button>
      );
    };

    createIsland({ root: container, component: App });
    flushScheduler();

    DefaultPortal.render({ children: 'Toast' });
    flushScheduler();
    expect(container.textContent).toContain('Toast');
  });
});

it('should order a batch of writers at the host without repeatedly comparing mounted siblings', () => {
  const { container, cleanup } = createTestContainer();
  const compare = vi.spyOn(Element.prototype, 'compareDocumentPosition');
  const ids = Array.from({ length: 50 }, (_, i) => i);
  const Writer = ({ id }: { id: number }) =>
    DefaultPortal.render({ children: <b>{id}</b> });
  try {
    createIsland({
      root: container,
      component: () => (
        <main>
          {ids.map((id) => (
            <section key={id}>
              <Writer id={id} />
            </section>
          ))}
          <DefaultPortal />
        </main>
      ),
    });
    flushScheduler();
    expect(
      Array.from(container.querySelectorAll('b'), (el) =>
        Number(el.textContent)
      )
    ).toEqual(ids);
    expect(compare.mock.calls.length).toBeLessThan(ids.length * 4);
  } finally {
    compare.mockRestore();
    cleanup();
  }
});
