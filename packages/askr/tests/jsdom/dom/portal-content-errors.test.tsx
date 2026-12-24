import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '../../../src/index';
import { ErrorBoundary } from '../../../src/components';
import { definePortal, DefaultPortal, Portal } from '../../../src/foundations';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';
import { allowFrameworkWarnings } from '../../setup-env';

type Cell<T> = ReturnType<typeof state<T>>;

interface Kind {
  Host: () => unknown;
  write: (children: unknown) => unknown;
}

const DEFAULT = 'the default portal';

const kinds: [string, () => Kind][] = [
  [
    'a named portal',
    () => {
      const P = definePortal();
      return {
        Host: () => <P />,
        write: (children) => P.render({ children }),
      };
    },
  ],
  [
    DEFAULT,
    () => ({
      Host: () => <DefaultPortal />,
      write: (children) => <Portal>{children}</Portal>,
    }),
  ],
];

function Bomb(props: { on: boolean; name: string }) {
  if (props.on) throw new Error('boom');
  return <b>{props.name}</b>;
}

describe.each(kinds)('content that throws in %s', (kind, make) => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    // Some cells are read only by the components below the one that has them.
    allowFrameworkWarnings('Unused state variable');
  });

  afterEach(() => cleanup());

  function mount(view: () => unknown): void {
    createIsland({ root: container, component: () => view() as never });
    flushScheduler();
  }

  const content = () =>
    Array.from(container.querySelectorAll('b'), (b) => b.textContent).join();
  const text = () => container.querySelector('div')!.textContent;

  /** Flush, returning the messages of what was thrown. */
  function failures(change: () => void): string[] {
    try {
      change();
      flushScheduler();
      return [];
    } catch (error) {
      const all = error instanceof AggregateError ? error.errors : [error];
      return all.map((e) => (e instanceof Error ? e.message : String(e)));
    }
  }

  describe.each([1, 2])('with %i writers', (count) => {
    const names = ['a', 'b'].slice(0, count);
    const shown = names.join();
    let portal: Kind;
    let open: Cell<boolean>;
    let bomb: Cell<boolean>;
    let host: Cell<boolean>;

    function Writer(props: { name: string; on: boolean }) {
      return portal.write(<Bomb name={props.name} on={props.on} />) as never;
    }
    const writers = () =>
      names.map((name) => (
        <Writer key={name} name={name} on={bomb() && name === 'a'} />
      ));
    function declare(initial: { open: boolean; bomb: boolean }) {
      portal = make();
      return () => {
        open = state(initial.open);
        bomb = state(initial.bomb);
        host = state(true);
      };
    }

    it('should show content that failed first and then works', () => {
      const init = declare({ open: false, bomb: true });
      mount(() => {
        init();
        return (
          <div>
            {host() ? <portal.Host /> : null}
            {open() ? writers() : null}
          </div>
        );
      });

      expect(failures(() => open.set(true))).toEqual(['boom']);
      expect(failures(() => bomb.set(false))).toEqual([]);
      expect(content()).toBe(shown);
      expect(failures(() => bomb.set(true))).toEqual(['boom']);
      expect(failures(() => bomb.set(false))).toEqual([]);
      expect(content()).toBe(shown);
    });

    it('should leave nothing behind when unmounted while failing', () => {
      const init = declare({ open: false, bomb: true });
      mount(() => {
        init();
        return (
          <div>
            {host() ? <portal.Host /> : null}
            {open() ? writers() : null}
          </div>
        );
      });

      expect(failures(() => open.set(true))).toEqual(['boom']);
      // Without its explicit host, default content moves to the automatic one.
      expect(failures(() => host.set(false))).toEqual(
        kind === DEFAULT ? ['boom'] : []
      );
      expect(failures(() => bomb.set(false))).toEqual([]);
      expect(content()).toBe(kind === DEFAULT ? shown : '');
      expect(failures(() => host.set(true))).toEqual([]);
      expect(content()).toBe(shown);

      expect(failures(() => open.set(false))).toEqual([]);
      expect(failures(() => bomb.set(true))).toEqual([]);
      expect(failures(() => open.set(true))).toEqual(['boom']);
      expect(failures(() => open.set(false))).toEqual([]);
      expect(content()).toBe('');
    });

    it('should show the other content when the failing writer leaves', () => {
      const init = declare({ open: false, bomb: true });
      mount(() => {
        init();
        return (
          <div>
            <portal.Host />
            {open() ? writers() : null}
            <Writer name="c" on={false} />
          </div>
        );
      });

      expect(failures(() => open.set(true))).toEqual(['boom']);
      expect(failures(() => open.set(false))).toEqual([]);
      expect(content()).toBe('c');
    });

    it('should report once without a boundary and apply the rest', () => {
      const init = declare({ open: true, bomb: false });
      mount(() => {
        init();
        return (
          <div>
            <portal.Host />
            {writers()}
            <i>{bomb() ? 'on' : 'off'}</i>
          </div>
        );
      });

      expect(failures(() => bomb.set(true))).toEqual(['boom']);
      expect(container.querySelector('i')!.textContent).toBe('on');
      expect(content()).toBe(shown);
      expect(failures(() => bomb.set(false))).toEqual([]);
      expect(content()).toBe(shown);
    });

    it.each([
      ['the host', false, true, 'host'],
      ['the writer', true, false, 'writer'],
      ['both', true, true, 'writer'],
    ])(
      'should use the boundary around %s on an update and after a reset',
      (_where, atWriter, atHost, expected) => {
        const onError = vi.fn();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        let reset!: () => void;
        const fallback =
          (name: string) => (_error: unknown, again: () => void) => {
            reset = again;
            return <u>{name}</u>;
          };
        const init = declare({ open: true, bomb: false });
        const wrap = (on: boolean, name: string, children: unknown) =>
          on ? (
            <ErrorBoundary fallback={fallback(name)} onError={onError}>
              {children as never}
            </ErrorBoundary>
          ) : (
            children
          );
        mount(() => {
          init();
          return (
            <div>
              {wrap(atHost, 'host', <portal.Host />)}
              {wrap(atWriter, 'writer', writers())}
            </div>
          );
        });

        expect(failures(() => bomb.set(true))).toEqual([]);
        expect(container.querySelector('u')!.textContent).toBe(expected);
        expect(container.querySelectorAll('u').length).toBe(1);
        expect(onError).toHaveBeenCalled();
        expect(failures(() => bomb.set(false))).toEqual([]);
        expect(failures(() => reset())).toEqual([]);
        expect(container.querySelector('u')).toBeNull();
        expect(content()).toBe(shown);
        vi.restoreAllMocks();
      }
    );

    it('should pass a fallback that throws on to the next boundary', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      function Broken(): never {
        throw new Error('fallback');
      }
      const init = declare({ open: true, bomb: false });
      mount(() => {
        init();
        return (
          <div>
            <ErrorBoundary fallback={<u>outer</u>}>
              <ErrorBoundary fallback={<Broken />}>
                <portal.Host />
              </ErrorBoundary>
            </ErrorBoundary>
            {writers()}
          </div>
        );
      });

      expect(failures(() => bomb.set(true))).toEqual([]);
      expect(text()).toBe('outer');
      vi.restoreAllMocks();
    });
  });

  describe('that updates on its own', () => {
    let broken: Cell<unknown>;

    function Own() {
      broken = state<unknown>(null);
      if (broken()) throw broken();
      return <b>ok</b>;
    }

    it.each([
      ['an Error', new Error('later')],
      ['a string', 'later'],
    ])(
      'should reach the boundary around the host with %s thrown',
      (_kind, error) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const portal = make();
        function Writer() {
          return portal.write(<Own />) as never;
        }
        mount(() => (
          <div>
            <ErrorBoundary fallback={<u>host</u>}>
              <portal.Host />
            </ErrorBoundary>
            <Writer />
          </div>
        ));

        expect(failures(() => broken.set(error))).toEqual([]);
        expect(text()).toBe('host');
        vi.restoreAllMocks();
      }
    );

    it.each(['an event', 'a timer'])(
      'should reach the boundary around the host from %s',
      async (from) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const portal = make();
        let bomb!: Cell<boolean>;
        function Writer() {
          bomb = state(false);
          return portal.write(
            <span>{() => (bomb() ? <Bomb on name="x" /> : 'fine')}</span>
          ) as never;
        }
        mount(() => (
          <div>
            <ErrorBoundary fallback={<u>host</u>}>
              <portal.Host />
            </ErrorBoundary>
            <Writer />
            <button onClick={() => bomb.set(true)} />
          </div>
        ));

        if (from === 'an event') container.querySelector('button')!.click();
        else
          await new Promise<void>((done) =>
            setTimeout(() => {
              bomb.set(true);
              done();
            })
          );
        expect(failures(() => {})).toEqual([]);
        expect(container.querySelector('u')!.textContent).toBe('host');
        vi.restoreAllMocks();
      }
    );
  });

  it('should reach the host boundary when a writer update throws a string', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const portal = make();
    let bomb!: Cell<boolean>;
    function Text(props: { on: boolean }) {
      if (props.on) throw 'later';
      return <b>ok</b>;
    }
    function Writer() {
      bomb = state(false);
      return portal.write(<Text on={bomb()} />) as never;
    }
    mount(() => (
      <div>
        <ErrorBoundary fallback={<u>host</u>}>
          <portal.Host />
        </ErrorBoundary>
        <Writer />
      </div>
    ));

    expect(failures(() => bomb.set(true))).toEqual([]);
    expect(text()).toBe('host');
    vi.restoreAllMocks();
  });

  it('should use the boundary around a host in another root', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Layer = definePortal();
    let bomb!: Cell<boolean>;
    const other = createTestContainer();
    function Writer() {
      bomb = state(false);
      Layer.render({ children: <Bomb on={bomb()} name="x" /> });
      return null;
    }
    try {
      createIsland({
        root: other.container,
        component: () => (
          <ErrorBoundary fallback={<u>host</u>}>
            <Layer />
          </ErrorBoundary>
        ),
      });
      mount(() => (
        <div>
          <Writer />
        </div>
      ));
      expect(other.container.textContent).toBe('x');

      expect(failures(() => bomb.set(true))).toEqual([]);
      expect(other.container.textContent).toBe('host');
    } finally {
      other.cleanup();
      vi.restoreAllMocks();
    }
  });
});
