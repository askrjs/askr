import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { batch, defineScope, readScope, state } from '../../../src';
import { cleanupApp, createSPA, hasApp, hydrateSPA } from '../../../src/boot';
import { currentRoute, group, route } from '../../../src/router/route';
import { navigate } from '../../../src/router/navigate';
import { renderToStringSync } from '../../../src/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import {
  currentRouteRegistry,
  resetRouteState,
  routeRegistryFromTable,
} from '../../router-test-utils';

describe('state writes while a route commits', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    resetRouteState();
    window.history.replaceState({}, '', '/');
  });
  afterEach(() => {
    cleanupApp(container);
    cleanup();
    resetRouteState();
    window.history.replaceState({}, '', '/');
  });

  const listeners: Array<(event: ErrorEvent) => void> = [];
  afterEach(() => {
    for (const listener of listeners.splice(0)) {
      window.removeEventListener('error', listener);
    }
  });
  function captureReports(): unknown[] {
    const reported: unknown[] = [];
    const listener = (event: ErrorEvent) => {
      event.preventDefault();
      reported.push(event.error);
    };
    listeners.push(listener);
    window.addEventListener('error', listener);
    return reported;
  }

  const text = () => container.querySelector('[data-out]')!.textContent;
  const focus = (el: Element | null) => (el as HTMLElement | null)?.focus();

  it('should show writes made while hydrating and after', async () => {
    let setCount!: (value: number) => void;
    function App() {
      const focused = state(false);
      const count = state(0);
      setCount = count.set;
      return (
        <div>
          <input ref={focus} onFocus={() => focused.set(true)} />
          <p data-out="true">{`${focused()} ${count()}`}</p>
        </div>
      );
    }
    container.innerHTML = renderToStringSync(() => <App />);
    const output = container.querySelector('p');
    await hydrateSPA({
      root: container,
      registry: routeRegistryFromTable([{ path: '/', handler: App }]),
    });
    flushScheduler();
    expect(container.querySelector('p')).toBe(output);
    expect(text()).toBe('true 0');

    setCount(2);
    flushScheduler();
    expect(text()).toBe('true 2');
  });

  it('should show what a departing ref writes for the next page', async () => {
    const Left = defineScope<() => string>(() => 'none');
    let bump!: () => void;
    function Shell({ children }: { children?: unknown }) {
      const left = state('no');
      const count = state(0);
      bump = () => count.set(count() + 1);
      const value = () => `${left()} ${count()}`;
      return (
        <Left value={value}>
          <input
            ref={(el) => {
              if (!el) return;
              el.addEventListener('left', () => left.set('yes'), {
                once: true,
              });
            }}
          />
          <main>{children}</main>
        </Left>
      );
    }
    function First() {
      return (
        <p
          ref={(el) => {
            if (el) return;
            container.querySelector('input')!.dispatchEvent(new Event('left'));
          }}
        />
      );
    }
    function Second() {
      const value = readScope(Left);
      return <b data-out="true">{() => value()}</b>;
    }
    group({ layout: Shell }, () => {
      route('/', First);
      route('/second', Second);
    });
    await createSPA({ root: container, registry: currentRouteRegistry() });
    flushScheduler();
    navigate('/second');
    flushScheduler();
    expect(text()).toBe('yes 0');
    bump();
    flushScheduler();
    expect(text()).toBe('yes 1');
  });

  it('should finish a navigation when a write during it fails to render', async () => {
    let fail!: () => void;
    function First() {
      return <p data-out="true">first</p>;
    }
    function Second() {
      const broken = state(false);
      fail = () => broken.set(true);
      if (broken()) throw new Error('broken on arrival');
      return (
        <p
          data-out="true"
          ref={(el) => {
            (el as HTMLElement | null)?.click();
          }}
          onClick={() => fail()}
        >
          second
        </p>
      );
    }
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      event.preventDefault();
      reported.push(event.error);
    };
    window.addEventListener('error', report);
    try {
      route('/', First);
      route('/second', Second);
      await createSPA({ root: container, registry: currentRouteRegistry() });
      flushScheduler();
      navigate('/second');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(window.location.pathname).toBe('/second');
      expect(text()).toBe('second');
      expect(String(reported[0])).toContain('broken on arrival');
    } finally {
      window.removeEventListener('error', report);
    }
  });

  it('should attach every ref before rendering a write to a mounted component', async () => {
    const log: string[] = [];
    function Page() {
      const version = currentRoute().query.get('v') ?? '1';
      const clicks = state(0);
      log.push('render');
      return (
        <div>
          <button
            data-out="true"
            ref={(el) => {
              if (!el || version !== '2' || clicks() > 0) return;
              (el as HTMLElement).click();
              log.push(`after click ${el.textContent}`);
            }}
            onClick={() => clicks.set(1)}
          >
            {clicks()}
          </button>
          <p
            ref={(el) => {
              if (el) log.push('ref p');
            }}
          />
        </div>
      );
    }
    route('/', Page);
    await createSPA({ root: container, registry: currentRouteRegistry() });
    flushScheduler();
    log.length = 0;

    await navigate('/?v=2');
    flushScheduler();
    expect(log.slice(0, 4)).toEqual([
      'render',
      'after click 0',
      'ref p',
      'render',
    ]);
    expect(text()).toBe('1');
  });

  /** A component whose write during its first commit cannot be rendered. */
  const failing = (how: 'focus' | 'click' | 'batch' | 'direct' | 'ref') =>
    function Failing() {
      const bad = state(false);
      if (bad()) throw new Error('boom');
      return (
        <input
          data-failing="true"
          ref={(el) => {
            if (!el) return;
            if (how === 'focus') el.focus();
            if (how === 'click') (el as HTMLElement).click();
            if (how === 'batch') batch(() => bad.set(true));
            if (how === 'direct') bad.set(true);
            if (how === 'ref') throw new Error('boom');
          }}
          onFocus={() => bad.set(true)}
          onClick={() => bad.set(true)}
        />
      );
    };

  const Two = () => <p data-out="true">two</p>;

  async function expectCompleteApp(reported: unknown[]) {
    expect(container.querySelector('[data-failing]')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reported.map(String).join()).toContain('boom');
    navigate('/two');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.location.pathname).toBe('/two');
    expect(text()).toBe('two');
  }

  for (const how of ['focus', 'click', 'batch', 'direct', 'ref'] as const) {
    it(`should report a failure after the first commit (${how}) and finish createSPA`, async () => {
      route('/', failing(how));
      route('/two', Two);
      const reported = captureReports();
      await createSPA({ root: container, registry: currentRouteRegistry() });
      await expectCompleteApp(reported);
    });

    it(`should report a failure after the first commit (${how}) and finish hydrateSPA`, async () => {
      const First = failing(how);
      container.innerHTML = '<input data-failing="true">';
      const reported = captureReports();
      await hydrateSPA({
        root: container,
        registry: routeRegistryFromTable([
          { path: '/', handler: First },
          { path: '/two', handler: Two },
        ]),
        hydrate: { verifyMarkup: false },
      });
      await expectCompleteApp(reported);
    });
  }

  it('should leave nothing of an app whose first render throws', async () => {
    route('/', () => {
      throw new Error('first render');
    });
    const registry = currentRouteRegistry();
    await expect(createSPA({ root: container, registry })).rejects.toThrow(
      'first render'
    );
    expect(hasApp(container)).toBe(false);

    container.innerHTML = '<p>server</p>';
    await expect(
      hydrateSPA({
        root: container,
        registry,
        hydrate: { verifyMarkup: false },
      })
    ).rejects.toThrow('first render');
    expect(hasApp(container)).toBe(false);
  });
});
