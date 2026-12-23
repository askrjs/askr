import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { cleanupApp, createSPA } from '../../../src/boot';
import { defineScope, derive, readScope, state } from '../../../src/index';
import { navigate } from '../../../src/router/navigate';
import { currentRoute, route } from '../../../src/router/route';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { currentRouteRegistry, resetRouteState } from '../../router-test-utils';

const Version = defineScope('none');

/**
 * A ref runs after the DOM is applied and before the provider's commit has
 * finished, so what it clicks renders in between.
 */
describe('scope provider rendering again before it commits', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    resetRouteState();
    window.history.replaceState({}, '', '/?v=1');
  });

  afterEach(() => {
    cleanupApp(container);
    cleanup();
    resetRouteState();
    window.history.replaceState({}, '', '/');
  });

  const text = (id: string) =>
    container.querySelector(`[data-${id}]`)!.textContent;
  const click = (id: string) =>
    container.querySelector<HTMLButtonElement>(`[data-${id}]`)!.click();

  async function start(onMounted: () => void) {
    let renders = 0;
    let mounted = false;
    const ref = (element: Element | null) => {
      if (!element || mounted) return;
      mounted = true;
      onMounted();
    };
    function Reader() {
      const own = state(0);
      renders++;
      return (
        <button data-reader={'true'} onClick={() => own.set(own() + 1)}>
          {`${readScope(Version)}/${own()}`}
        </button>
      );
    }
    function Derived() {
      const own = state(0);
      const both = derive(() => `${readScope(Version)}/${own()}`);
      return (
        <button data-derived={'true'} onClick={() => own.set(own() + 1)}>
          {() => both()}
        </button>
      );
    }
    // The same element on every render, so only the scope reaches below it.
    const body = (
      <div>
        <Reader />
        <Derived />
      </div>
    );
    function Page() {
      const version = currentRoute().query.get('v') ?? '';
      const other = state(0);
      return (
        <Version value={version}>
          {body}
          <button data-other={'true'} onClick={() => other.set(other() + 1)}>
            {String(other())}
          </button>
          {version === '2' ? <i ref={ref} /> : null}
        </Version>
      );
    }
    route('/', Page);
    await createSPA({ root: container, registry: currentRouteRegistry() });
    flushScheduler();
    return () => renders;
  }

  async function go(path: string) {
    await navigate(path);
    flushScheduler();
  }

  it('should still update readers below a reused element', async () => {
    const renders = await start(() => click('other'));
    await go('/?v=2');

    expect(text('other')).toBe('1');
    expect(text('reader')).toBe('2/0');
    expect(text('derived')).toBe('2/0');
    expect(renders()).toBe(2);

    click('reader');
    click('derived');
    flushScheduler();
    expect(text('reader')).toBe('2/1');
    expect(text('derived')).toBe('2/1');
  });

  it('should not ignore the own state of a reader it has yet to update', async () => {
    const seen: Array<string | null> = [];
    await start(() => {
      click('reader');
      click('derived');
      flushScheduler();
      seen.push(text('reader'), text('derived'));
    });
    await go('/?v=2');

    expect(seen).toEqual(['2/1', '2/1']);
    expect(text('reader')).toBe('2/1');
    expect(text('derived')).toBe('2/1');
  });

  it('should keep a state change made while a commit that then fails is applied', async () => {
    let setVersion: (value: string) => void = () => {};
    function Reader() {
      const own = state(0);
      return (
        <button data-reader={'true'} onClick={() => own.set(own() + 1)}>
          {`${readScope(Version)}/${own()}`}
        </button>
      );
    }
    const body = (
      <div>
        <Reader />
      </div>
    );
    function Page() {
      const [version, update] = state('1');
      setVersion = (value) => update.call(null, value);
      return (
        <Version value={version()}>
          {body}
          {version() === '2' ? <i /> : null}
        </Version>
      );
    }
    route('/', Page);
    await createSPA({ root: container, registry: currentRouteRegistry() });
    flushScheduler();

    const insert = Node.prototype.insertBefore;
    const spy = vi
      .spyOn(Node.prototype, 'insertBefore')
      .mockImplementation(function (this: Node, node, before) {
        if (node.nodeName !== 'I') {
          return insert.call(this, node, before) as never;
        }
        click('reader');
        throw new Error('insert failed');
      });
    setVersion('2');
    expect(() => flushScheduler()).toThrow('insert failed');
    spy.mockRestore();
    flushScheduler();

    expect(text('reader')).toBe('1/1');
  });

  it('should update every reader when two values are provided before a commit', async () => {
    function Reader() {
      return <i data-reader={'true'}>{readScope(Version)}</i>;
    }
    function Derived() {
      const version = derive(() => readScope(Version));
      return <i data-derived={'true'}>{() => version()}</i>;
    }
    const body = (
      <div>
        <Reader />
        <Derived />
        <i data-child={'true'}>{() => readScope(Version)}</i>
        <i data-bound={'true'} title={() => readScope(Version)} />
      </div>
    );
    let mounted = false;
    function Page() {
      const version = currentRoute().query.get('v') ?? '';
      const other = state(0);
      const ref = (element: Element | null) => {
        if (!element || mounted) return;
        mounted = true;
        (element as HTMLElement).click();
      };
      return (
        <Version value={`${version}.${other()}`}>
          {body}
          {version === '2' ? (
            <button ref={ref} onClick={() => other.set(1)} />
          ) : null}
        </Version>
      );
    }
    route('/', Page);
    await createSPA({ root: container, registry: currentRouteRegistry() });
    flushScheduler();

    await go('/?v=2');

    expect(text('reader')).toBe('2.1');
    expect(text('derived')).toBe('2.1');
    expect(text('child')).toBe('2.1');
    expect(container.querySelector('[data-bound]')!.getAttribute('title')).toBe(
      '2.1'
    );
  });
});
