import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  defineScope,
  derive,
  readScope,
  selector,
  state,
} from '../../../src/index';
import { ErrorBoundary } from '../../../src/components';
import { watch } from '../../../src/resources';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';

const Theme = defineScope('none');

let setTheme: (value: string) => void;

function ThemeProvider(props: { children?: unknown }) {
  const [theme, update] = state('light');
  setTheme = (value) => update.call(null, value);
  return <Theme value={theme()}>{props.children}</Theme>;
}

function strict(): string {
  const theme = readScope(Theme);
  if (theme === 'broken') throw new Error('render failed');
  return theme;
}

describe('scope readers that fail or run later', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
  });

  afterEach(() => cleanup());

  function mount(component: () => unknown) {
    createIsland({ root: container, component: component as never });
    flushScheduler();
  }

  function change(value: string) {
    setTheme(value);
    flushScheduler();
  }

  const shown = () => container.querySelector('[data-out]')!.textContent;

  function Component() {
    return <b data-out={'true'}>{strict()}</b>;
  }

  const readers: Array<[string, () => unknown, () => string | null]> = [
    ['component', () => <Component />, () => shown()],
    ['function child', () => <b data-out={'true'}>{() => strict()}</b>, shown],
    [
      'prop binding',
      () => <b data-out={() => strict()} />,
      () => container.querySelector('b')!.getAttribute('data-out'),
    ],
  ];

  it.each(readers)(
    'should keep following after a failed update of a %s below an element',
    (_, reader, read) => {
      mount(() => (
        <ThemeProvider>
          <div>{reader()}</div>
        </ThemeProvider>
      ));

      setTheme('broken');
      expect(() => flushScheduler()).toThrow('render failed');
      change('dim');
      expect(read()).toBe('dim');
      change('dark');
      expect(read()).toBe('dark');
    }
  );

  it('should read the provider from a derived value bound below an element', () => {
    function Holder() {
      const theme = derive(() => readScope(Theme));
      return (
        <div>
          <b data-out={() => theme()}>{() => theme()}</b>
        </div>
      );
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <Holder />
        </div>
      </ThemeProvider>
    ));

    for (const value of ['dark', 'dim']) {
      change(value);
      expect(shown()).toBe(value);
      expect(container.querySelector('b')!.getAttribute('data-out')).toBe(
        value
      );
    }
  });

  it('should recompute a derived value with a stable function once per change', () => {
    const read = () => readScope(Theme);
    let renders = 0;
    function Reader() {
      const theme = derive(read);
      renders++;
      return <b data-out={'true'}>{theme()}</b>;
    }
    mount(() => (
      <ThemeProvider>
        <Reader />
      </ThemeProvider>
    ));

    change('dark');
    expect(shown()).toBe('dark');
    change('dim');
    expect(shown()).toBe('dim');
    expect(renders).toBe(3);
  });

  it('should keep a derived value shared by several readers in step', () => {
    function Holder() {
      const theme = derive(() => readScope(Theme));
      const Direct = () => <i>{theme()}</i>;
      const Below = () => <u>{theme()}</u>;
      return (
        <>
          <Direct />
          <p>
            <Below />
          </p>
        </>
      );
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <Holder />
        </div>
      </ThemeProvider>
    ));

    for (const value of ['dark', 'dim']) {
      change(value);
      expect(container.querySelector('i')!.textContent).toBe(value);
      expect(container.querySelector('u')!.textContent).toBe(value);
    }
  });

  it('should keep a derived value on the committed scope after a rolled-back change', () => {
    let tick!: () => void;
    function Holder() {
      const [n, setN] = state(0);
      tick = () => setN(n() + 1);
      const theme = derive(() => readScope(Theme));
      return (
        <p>
          {n()}:{theme()}
        </p>
      );
    }
    function Boom() {
      strict();
      return null;
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <Holder />
        </div>
        <Boom />
      </ThemeProvider>
    ));

    setTheme('broken');
    expect(() => flushScheduler()).toThrow('render failed');
    expect(container.textContent).toBe('0:light');
    tick();
    flushScheduler();
    expect(container.textContent).toBe('1:light');
    change('dark');
    expect(container.textContent).toBe('1:dark');
  });

  it('should read the provider from a selector source', () => {
    function Reader() {
      const is = selector(() => readScope(Theme));
      return (
        <div>
          <b data-out={() => String(is('dark'))} />
        </div>
      );
    }
    mount(() => (
      <ThemeProvider>
        <section>
          <Reader />
        </section>
      </ThemeProvider>
    ));
    const value = () => container.querySelector('b')!.getAttribute('data-out');

    change('dark');
    expect(value()).toBe('true');
    change('dim');
    expect(value()).toBe('false');
  });

  it('should read the provider from a watch source', async () => {
    const seen: string[] = [];
    function Reader() {
      watch(
        () => readScope(Theme),
        (value) => {
          seen.push(`${value}/${readScope(Theme)}`);
        }
      );
      return null;
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <Reader />
        </div>
      </ThemeProvider>
    ));
    await Promise.resolve();
    flushScheduler();

    change('dark');
    await Promise.resolve();
    flushScheduler();
    expect(seen).toEqual(['light/light', 'dark/dark']);
  });

  it('should deliver a value an ErrorBoundary rejected to nobody', () => {
    function Boom() {
      strict();
      return null;
    }
    mount(() => (
      <ThemeProvider>
        <ErrorBoundary fallback={<em>failed</em>}>
          <section>
            <Component />
          </section>
          <Boom />
        </ErrorBoundary>
      </ThemeProvider>
    ));

    change('broken');
    expect(container.querySelector('em')).not.toBeNull();
    expect(container.querySelector('b')).toBeNull();
  });

  it.each([
    ['with other readers', true],
    ['without other readers', false],
  ])(
    'should drop a derived value first read in a discarded render, %s',
    (_, others) => {
      // Stable functions, so only a change to what they read recomputes them.
      const readTheme = () => readScope(Theme);
      let theme!: () => string;
      const mark = () => `${theme()}!`;
      function Holder(props: { shown: boolean }) {
        theme = derive(readTheme);
        const marked = derive(mark);
        return <b data-out={'true'}>{props.shown ? marked() : 'hidden'}</b>;
      }
      let fail = true;
      function Boom() {
        if (readScope(Theme) === 'dark' && fail) throw new Error('boom');
        return null;
      }
      let apply!: (theme: string, shown: boolean) => void;
      function App() {
        const [theme, setValue] = state('light');
        const [show, setShow] = state(false);
        apply = (nextTheme, nextShow) => {
          setValue(nextTheme);
          setShow(nextShow);
        };
        return (
          <Theme value={theme()}>
            <Holder shown={show()} />
            <Boom />
            {others ? <i>{() => readScope(Theme)}</i> : null}
          </Theme>
        );
      }
      mount(() => <App />);

      apply('dark', true);
      expect(() => flushScheduler()).toThrow('boom');
      fail = false;
      apply('light', false);
      flushScheduler();
      apply('light', true);
      flushScheduler();

      expect(shown()).toBe('light!');
    }
  );
});
