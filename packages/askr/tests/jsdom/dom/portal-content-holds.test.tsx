/**
 * Where default content goes while boundaries around an explicit host show
 * their fallbacks, and which boundary takes a failure through nested portals.
 */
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

describe('portal content and boundaries', () => {
  let container: HTMLElement;
  let cleanup: () => void;
  let reset: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    allowFrameworkWarnings('Unused state variable');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function mount(view: () => unknown): void {
    createIsland({ root: container, component: () => view() as never });
    flushScheduler();
  }

  function change(run: () => void): void {
    run();
    flushScheduler();
  }

  const fallback = (name: string) => (_error: unknown, again: () => void) => {
    reset = again;
    return <u>{name}</u>;
  };
  const shown = () =>
    Array.from(container.querySelectorAll('b, u'), (el) => el.textContent);

  it.each(['render', 'binding'])(
    'should keep content off the automatic host after a reset that fails again in a %s',
    (where) => {
      let broken!: Cell<boolean>;
      let label!: Cell<string>;
      const check = () => {
        if (broken()) throw new Error('boom');
        return 'fine';
      };
      function Bomb() {
        check();
        return <b>bad</b>;
      }
      function Failing() {
        broken = state(false);
        return (
          <Portal>
            {where === 'render' ? (
              <Bomb key={String(broken())} />
            ) : (
              <b title={check}>bad</b>
            )}
          </Portal>
        );
      }
      function Healthy() {
        label = state('ok');
        return (
          <Portal>
            <b>{label()}</b>
          </Portal>
        );
      }
      mount(() => (
        <div>
          <ErrorBoundary fallback={fallback('caught')}>
            <DefaultPortal />
          </ErrorBoundary>
          <Failing />
          <Healthy />
        </div>
      ));

      change(() => broken.set(true));
      expect(shown()).toEqual(['caught']);
      change(() => reset());
      expect(shown()).toEqual(['caught']);
      change(() => label.set('still'));
      expect(shown()).toEqual(['caught']);
      change(() => broken.set(false));
      expect(shown()).toEqual(['caught']);
      change(() => reset());
      expect(shown()).toEqual(['bad', 'still']);
    }
  );

  it.each([2, 3])(
    'should reach the host boundary of the outermost of %i portals on an update',
    (depth) => {
      const portals = Array.from({ length: depth }, () => definePortal());
      let broken!: Cell<boolean>;
      function Bomb(props: { on: boolean }) {
        if (props.on) throw new Error('boom');
        return <b>inner</b>;
      }
      function Writer(props: { at: number }) {
        const Target = portals[props.at]!;
        const Next = portals[props.at + 1];
        if (!Next) {
          broken = state(false);
          return Target.render({ children: <Bomb on={broken()} /> });
        }
        return Target.render({
          children: (
            <i>
              <Next />
            </i>
          ),
        });
      }
      const Outer = portals[0]!;
      mount(() => (
        <div>
          <ErrorBoundary fallback={fallback('outer')}>
            <Outer />
          </ErrorBoundary>
          {portals.map((_, at) => (
            <Writer key={at} at={at} />
          ))}
        </div>
      ));
      expect(shown()).toEqual(['inner']);

      change(() => broken.set(true));
      expect(shown()).toEqual(['outer']);
      change(() => broken.set(false));
      change(() => reset());
      expect(shown()).toEqual(['inner']);
    }
  );

  it('should return content from a host that a fallback shows and hides', () => {
    let host!: Cell<boolean>;
    function Broken(): never {
      throw new Error('boom');
    }
    mount(() => {
      host = state(true);
      return (
        <div>
          <ErrorBoundary
            fallback={
              <ErrorBoundary fallback={<u>inner</u>}>
                {host() ? <DefaultPortal /> : null}
              </ErrorBoundary>
            }
          >
            <Broken />
          </ErrorBoundary>
          <Portal>
            <b>content</b>
          </Portal>
        </div>
      );
    });
    expect(shown()).toEqual(['content']);
    expect(container.querySelector(':scope > div > b')).not.toBeNull();

    change(() => host.set(false));
    expect(shown()).toEqual(['content']);
    expect(container.querySelector(':scope > div > b')).toBeNull();
    change(() => host.set(true));
    expect(shown()).toEqual(['content']);
    expect(container.querySelector(':scope > div > b')).not.toBeNull();
  });
});
