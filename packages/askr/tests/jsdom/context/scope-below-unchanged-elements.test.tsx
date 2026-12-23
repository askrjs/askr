import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { defineScope, derive, readScope, state } from '../../../src/index';
import { ErrorBoundary } from '../../../src/components';
import { Case, For, Match, Show } from '../../../src/control';
import {
  DefaultPortal,
  Portal,
  definePortal,
} from '../../../src/foundations/structures/portal';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';

// The provided values always differ from the default, so a reader that loses
// its provider is visible.
const Theme = defineScope('none');
const Size = defineScope('none');

type Setter<T> = { set(value: T): void };

let setTheme: (value: string) => void;

function ThemeProvider(props: { children?: unknown }) {
  const [theme, update] = state('light');
  setTheme = (value) => update.call(null, value);
  return <Theme value={theme()}>{props.children}</Theme>;
}

function Reader(props: { id?: string }) {
  return <span data-reader={props.id ?? 'reader'}>{readScope(Theme)}</span>;
}

describe('scope changes below unchanged elements', () => {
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

  const texts = (selector: string) =>
    [...container.querySelectorAll(selector)].map((el) => el.textContent);
  const readers = () => texts('[data-reader]');

  it('should update readers at any depth below an element', () => {
    mount(() => (
      <ThemeProvider>
        <Reader />
        <div>
          <Reader />
          <section>
            <ul>
              <li>
                <Reader />
              </li>
            </ul>
          </section>
        </div>
      </ThemeProvider>
    ));
    expect(readers()).toEqual(['light', 'light', 'light']);

    change('dark');
    expect(readers()).toEqual(['dark', 'dark', 'dark']);
    change('dim');
    expect(readers()).toEqual(['dim', 'dim', 'dim']);
  });

  it('should update readers inside a hoisted static element', () => {
    const hoisted = (
      <p>
        <Reader />
      </p>
    );
    mount(() => <ThemeProvider>{hoisted}</ThemeProvider>);

    change('dark');
    expect(readers()).toEqual(['dark']);
  });

  it('should update a function child and a prop binding', () => {
    mount(() => (
      <ThemeProvider>
        <div data-bound={() => readScope(Theme)}>{() => readScope(Theme)}</div>
      </ThemeProvider>
    ));
    const div = () => container.querySelector('[data-bound]')!;
    expect(div().textContent).toBe('light');
    expect(div().getAttribute('data-bound')).toBe('light');

    change('dark');
    expect(div().textContent).toBe('dark');
    expect(div().getAttribute('data-bound')).toBe('dark');
  });

  it('should update a reader that reads through a derived value', () => {
    function Derived() {
      const upper = derive(() => readScope(Theme).toUpperCase());
      return <span data-reader={'derived'}>{upper()}</span>;
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <Derived />
        </div>
      </ThemeProvider>
    ));

    change('dark');
    expect(readers()).toEqual(['DARK']);
  });

  it('should update a derived reader placed directly under the provider', () => {
    function Derived() {
      const upper = derive(() => readScope(Theme).toUpperCase());
      return <span data-reader={'derived'}>{upper()}</span>;
    }
    mount(() => (
      <ThemeProvider>
        <Derived />
      </ThemeProvider>
    ));

    change('dark');
    expect(readers()).toEqual(['DARK']);
  });

  it('should render only the readers when the reader is below an element', () => {
    const renders = { between: 0, inner: 0, sibling: 0, reader: 0, direct: 0 };
    function Sibling() {
      renders.sibling++;
      return <i />;
    }
    function CountedReader() {
      renders.reader++;
      return <span data-reader={'deep'}>{readScope(Theme)}</span>;
    }
    function DirectReader() {
      renders.direct++;
      return <span data-reader={'direct'}>{readScope(Theme)}</span>;
    }
    function Inner() {
      renders.inner++;
      return (
        <div>
          <CountedReader />
        </div>
      );
    }
    function Between() {
      renders.between++;
      return (
        <section>
          <Inner />
          <Sibling />
        </section>
      );
    }
    mount(() => (
      <ThemeProvider>
        <DirectReader />
        <div>
          <Between />
        </div>
      </ThemeProvider>
    ));
    expect(renders).toEqual({
      between: 1,
      inner: 1,
      sibling: 1,
      reader: 1,
      direct: 1,
    });

    change('dark');
    expect(readers()).toEqual(['dark', 'dark']);
    expect(renders).toEqual({
      between: 1,
      inner: 1,
      sibling: 1,
      reader: 2,
      direct: 2,
    });

    // The same value again is not a change.
    change('dark');
    expect(renders.reader).toBe(2);
    expect(renders.direct).toBe(2);
  });

  it('should keep nested providers of the same and of different scopes apart', () => {
    let setInner!: Setter<string>['set'];
    let setSize!: Setter<string>['set'];
    const renders = { outer: 0, shadowed: 0, both: 0 };
    function Outer() {
      renders.outer++;
      return <span data-outer={'true'}>{readScope(Theme)}</span>;
    }
    function Shadowed() {
      renders.shadowed++;
      return <span data-shadowed={'true'}>{readScope(Theme)}</span>;
    }
    function Both() {
      renders.both++;
      return (
        <span data-both={'true'}>
          {readScope(Theme)}/{readScope(Size)}
        </span>
      );
    }
    function SizeProvider(props: { children?: unknown }) {
      const [size, update] = state('s');
      setSize = (value) => update.call(null, value);
      return <Size value={size()}>{props.children}</Size>;
    }
    function InnerTheme(props: { children?: unknown }) {
      const [theme, update] = state('inner');
      setInner = (value) => update.call(null, value);
      return <Theme value={theme()}>{props.children}</Theme>;
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <Outer />
          <SizeProvider>
            <div>
              <Both />
              <InnerTheme>
                <div>
                  <Shadowed />
                </div>
              </InnerTheme>
            </div>
          </SizeProvider>
        </div>
      </ThemeProvider>
    ));
    const view = () => [
      ...texts('[data-outer]'),
      ...texts('[data-both]'),
      ...texts('[data-shadowed]'),
    ];
    expect(view()).toEqual(['light', 'light/s', 'inner']);

    change('dark');
    expect(view()).toEqual(['dark', 'dark/s', 'inner']);
    expect(renders).toEqual({ outer: 2, shadowed: 1, both: 2 });

    setSize('m');
    flushScheduler();
    expect(view()).toEqual(['dark', 'dark/m', 'inner']);

    setInner('other');
    flushScheduler();
    expect(view()).toEqual(['dark', 'dark/m', 'other']);
    expect(renders.outer).toBe(2);
    expect(renders.shadowed).toBe(2);
  });

  it('should update readers that appear after the scope changed', () => {
    let show!: () => void;
    function Toggle() {
      const [open, setOpen] = state(false);
      show = () => setOpen(true);
      return <div>{open() ? <Reader id="late" /> : null}</div>;
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <Toggle />
        </div>
      </ThemeProvider>
    ));

    change('dark');
    show();
    flushScheduler();
    expect(readers()).toEqual(['dark']);
    change('dim');
    expect(readers()).toEqual(['dim']);
  });

  it('should update readers in fragments, For rows and control branches', () => {
    const items = ['a', 'b'];
    mount(() => (
      <ThemeProvider>
        <div>
          <>
            <Reader />
          </>
          <ul>
            <For each={items} by={(item) => item}>
              {(item) => (
                <li data-row={item}>
                  {item}:{readScope(Theme)}
                </li>
              )}
            </For>
          </ul>
          <Show when={true}>
            <b>
              <Reader />
            </b>
          </Show>
          <Show when={() => readScope(Theme) === 'dark'}>
            <em data-when={'true'}>on</em>
          </Show>
          <Case>
            <Match when={true}>
              <Reader />
            </Match>
          </Case>
        </div>
      </ThemeProvider>
    ));
    expect(container.querySelector('[data-when]')).toBeNull();

    change('dark');
    expect(readers()).toEqual(['dark', 'dark', 'dark']);
    expect(texts('[data-row]')).toEqual(['a:dark', 'b:dark']);
    expect(container.querySelector('[data-when]')).not.toBeNull();
  });

  it('should update readers written into portals', () => {
    const Named = definePortal<unknown>();
    function Writer() {
      Named.render({
        children: (
          <aside>
            <Reader id="named" />
          </aside>
        ),
      });
      return null;
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <Portal>
            <aside>
              <Reader id="default" />
            </aside>
          </Portal>
          <Writer />
          <Named />
          <DefaultPortal />
        </div>
      </ThemeProvider>
    ));
    expect(readers()).toEqual(['light', 'light']);

    change('dark');
    expect(readers()).toEqual(['dark', 'dark']);
  });

  it('should update readers of rows reordered in the same commit', () => {
    let reorder!: () => void;
    function App() {
      const [value, setValue] = state({ theme: 'light', items: ['a', 'b'] });
      reorder = () => setValue({ theme: 'dark', items: ['b', 'c', 'a'] });
      return (
        <Theme value={value().theme}>
          <ul>
            <For each={() => value().items} by={(item) => item}>
              {(item) => (
                <li>
                  {item}
                  <div>
                    <Reader id={item} />
                  </div>
                </li>
              )}
            </For>
          </ul>
        </Theme>
      );
    }
    mount(() => <App />);
    const first = container.querySelector('li');

    reorder();
    flushScheduler();
    expect(texts('li')).toEqual(['bdark', 'cdark', 'adark']);
    expect(container.querySelectorAll('li')[2]).toBe(first);
  });

  it('should not render a reader removed by the update that changed the scope', () => {
    let update!: () => void;
    let renders = 0;
    function Gone() {
      renders++;
      return <span data-reader={'gone'}>{readScope(Theme)}</span>;
    }
    const kept = (
      <div>
        <Reader />
      </div>
    );
    function App() {
      const [value, setValue] = state({ theme: 'light', open: true });
      update = () => setValue({ theme: 'dark', open: false });
      return (
        <Theme value={value().theme}>
          {kept}
          {value().open ? (
            <p data-bound={() => readScope(Theme)}>
              <Gone />
              {() => readScope(Theme)}
            </p>
          ) : null}
        </Theme>
      );
    }
    mount(() => <App />);

    update();
    flushScheduler();
    expect(readers()).toEqual(['dark']);
    expect(container.querySelector('p')).toBeNull();
    expect(renders).toBe(1);
  });

  it('should keep readers on the committed value when the change rolls back', () => {
    let renders = 0;
    function CountedReader() {
      renders++;
      return <span data-reader={'counted'}>{readScope(Theme)}</span>;
    }
    function Boom() {
      if (readScope(Theme) === 'broken') throw new Error('render failed');
      return null;
    }
    mount(() => (
      <ThemeProvider>
        <Boom />
        <div>
          <CountedReader />
          <p data-bound={() => readScope(Theme)}>{() => readScope(Theme)}</p>
        </div>
      </ThemeProvider>
    ));
    const view = () => [
      ...readers(),
      ...texts('p'),
      container.querySelector('p')!.getAttribute('data-bound'),
    ];

    setTheme('broken');
    expect(() => flushScheduler()).toThrow('render failed');
    expect(view()).toEqual(['light', 'light', 'light']);
    // A change that never commits is not delivered to readers.
    expect(renders).toBe(1);

    change('dark');
    expect(view()).toEqual(['dark', 'dark', 'dark']);
  });

  it('should deliver a failed update below an element to its error boundary', () => {
    function Fragile() {
      if (readScope(Theme) === 'broken') throw new Error('render failed');
      return <span data-reader={'fragile'}>{readScope(Theme)}</span>;
    }
    mount(() => (
      <ThemeProvider>
        <div>
          <ErrorBoundary fallback={<em>failed</em>}>
            <Fragile />
          </ErrorBoundary>
          <Reader />
        </div>
      </ThemeProvider>
    ));

    change('broken');
    expect(container.querySelector('em')?.textContent).toBe('failed');
    expect(readers()).toEqual(['broken']);
  });
});
