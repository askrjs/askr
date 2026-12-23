import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { defineScope, readScope, state } from '../../../src';
import { cleanupApp, createSPA, hydrateSPA } from '../../../src/boot';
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
});
