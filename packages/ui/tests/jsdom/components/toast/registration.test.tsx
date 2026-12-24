import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '@askrjs/askr';
import {
  Toast,
  ToastClose,
  ToastHost,
  ToastTitle,
  ToastViewport,
} from '../../../../src/components/toast';
import { flushUpdates, mount, unmount } from '../../test-utils';

/** Far more renders than any settled interaction here needs. */
const RENDER_LIMIT = 8;

let container: HTMLElement | undefined;
let errors: unknown[];

beforeEach(() => {
  errors = [];
  vi.stubGlobal('reportError', (error: unknown) => errors.push(error));
});

afterEach(() => {
  unmount(container);
  container = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function settle() {
  for (let index = 0; index < 100; index += 1) await flushUpdates();
}

async function click(selector: string) {
  container!.querySelector<HTMLElement>(selector)!.click();
  await settle();
}

const titles = () =>
  [...container!.querySelectorAll('[data-toast-title="true"]')].map(
    (node) => node.textContent
  );

describe('Toast rendered by a child of ToastHost', () => {
  for (const [name, elementChild, inlineHandler] of [
    ['an element child', true, false],
    ['an inline handler', false, true],
    ['an element child and an inline handler', true, true],
  ] as const) {
    it(`should settle with ${name} at mount and after a click`, async () => {
      let renders = 0;
      const Saved = () => {
        renders += 1;
        const count = state(0);
        return (
          <>
            <button id="more" onClick={() => count.set(count() + 1)}>
              More
            </button>
            <Toast
              id="saved"
              onOpenChange={inlineHandler ? () => {} : undefined}
            >
              {elementChild ? (
                <ToastTitle>{`Saved ${count()}`}</ToastTitle>
              ) : (
                `Saved ${count()}`
              )}
            </Toast>
          </>
        );
      };

      container = mount(
        <ToastHost duration={Infinity}>
          <ToastViewport />
          <Saved />
        </ToastHost>
      );
      await settle();

      const toast = () => container!.querySelector('[data-toast="true"]');
      expect(errors).toEqual([]);
      expect(toast()?.textContent).toBe('Saved 0');
      expect(renders).toBeLessThan(RENDER_LIMIT);

      renders = 0;
      await click('#more');
      expect(errors).toEqual([]);
      expect(toast()?.textContent).toBe('Saved 1');
      expect(renders).toBeLessThan(RENDER_LIMIT);
    });
  }

  it('should settle a mapped list while toasts are added, removed and rerendered', async () => {
    let renders = 0;
    const List = () => {
      renders += 1;
      const ids = state(['a', 'b']);
      const version = state(0);
      return (
        <>
          <button id="add" onClick={() => ids.set([...ids(), 'c'])}>
            Add
          </button>
          <button
            id="remove"
            onClick={() => ids.set(ids().filter((id) => id !== 'a'))}
          >
            Remove
          </button>
          <button id="bump" onClick={() => version.set(version() + 1)}>
            Bump
          </button>
          {ids().map((id) => (
            <Toast key={id} id={id} onOpenChange={() => {}}>
              <ToastTitle>{`${id} ${version()}`}</ToastTitle>
            </Toast>
          ))}
        </>
      );
    };

    container = mount(
      <ToastHost duration={Infinity}>
        <ToastViewport />
        <List />
      </ToastHost>
    );
    await settle();
    expect(titles()).toEqual(['a 0', 'b 0']);

    for (const [button, expected] of [
      ['#add', ['a 0', 'b 0', 'c 0']],
      ['#bump', ['a 1', 'b 1', 'c 1']],
      ['#remove', ['b 1', 'c 1']],
    ] as const) {
      renders = 0;
      await click(button);
      expect(titles()).toEqual(expected);
      expect(renders).toBeLessThan(RENDER_LIMIT);
    }
    expect(errors).toEqual([]);
  });

  it('should settle in a nested app shell and remove the toast with its owner', async () => {
    let renders = 0;
    let leave!: () => void;
    const Page = () => {
      renders += 1;
      return (
        <Toast id="saved" onOpenChange={() => {}}>
          <ToastTitle>Saved</ToastTitle>
        </Toast>
      );
    };
    const Routes = () => {
      const onPage = state(true);
      leave = () => onPage.set(false);
      return (
        <main>
          <ToastViewport />
          {onPage() ? <Page /> : <p>Elsewhere</p>}
        </main>
      );
    };

    container = mount(
      <ToastHost duration={Infinity}>
        <Routes />
      </ToastHost>
    );
    await settle();
    expect(titles()).toEqual(['Saved']);
    expect(renders).toBeLessThan(RENDER_LIMIT);

    leave();
    await settle();
    expect(titles()).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('should call the latest handlers after a rerender, including on expiry', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const Saved = () => {
      const tag = state('old');
      const current = tag();
      return (
        <>
          <button id="retag" onClick={() => tag.set('new')}>
            Retag
          </button>
          {['closed', 'expired'].map((id) => (
            <Toast
              key={id}
              id={id}
              duration={id === 'expired' ? 1000 : Infinity}
              onOpenChange={() => calls.push(`${id} change ${current}`)}
            >
              <ToastTitle>{current}</ToastTitle>
              <ToastClose onPress={() => calls.push(`${id} press ${current}`)}>
                Close
              </ToastClose>
            </Toast>
          ))}
        </>
      );
    };

    container = mount(
      <ToastHost>
        <ToastViewport />
        <Saved />
      </ToastHost>
    );
    await settle();
    await click('#retag');
    expect(titles()).toEqual(['new', 'new']);

    await click('[data-toast="true"][id$="closed"] button');
    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    expect(calls).toEqual([
      'closed press new',
      'closed change new',
      'expired change new',
    ]);
    expect(titles()).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('should replace a toast whose id changes', async () => {
    const Saved = () => {
      const id = state('first');
      return (
        <>
          <button id="rename" onClick={() => id.set('second')}>
            Rename
          </button>
          <Toast id={id()}>
            <ToastTitle>{id()}</ToastTitle>
          </Toast>
        </>
      );
    };

    container = mount(
      <ToastHost duration={Infinity}>
        <ToastViewport />
        <Saved />
      </ToastHost>
    );
    await settle();
    await click('#rename');

    expect(titles()).toEqual(['second']);
    expect(errors).toEqual([]);
  });

  it('should show one toast per id and leave it to the one mounted last', async () => {
    const Saved = (props: { label: string }) => {
      const count = state(0);
      return (
        <>
          <button id={props.label} onClick={() => count.set(count() + 1)}>
            {props.label}
          </button>
          <Toast id="same">
            <ToastTitle>{`${props.label} ${count()}`}</ToastTitle>
          </Toast>
        </>
      );
    };

    container = mount(
      <ToastHost duration={Infinity}>
        <ToastViewport />
        <Saved label="one" />
        <Saved label="two" />
      </ToastHost>
    );
    await settle();
    expect(titles()).toEqual(['two 0']);

    await click('#one');
    expect(titles()).toEqual(['two 0']);
    await click('#two');
    expect(titles()).toEqual(['two 1']);
    expect(errors).toEqual([]);
  });

  it('should move a toast between hosts', async () => {
    const App = () => {
      const target = state('left');
      const toast = (
        <Toast id="moving">
          <ToastTitle>Moving</ToastTitle>
        </Toast>
      );
      return (
        <>
          <button id="move" onClick={() => target.set('right')}>
            Move
          </button>
          {['left', 'right'].map((side) => (
            <ToastHost key={side} id={side} duration={Infinity}>
              <ToastViewport data-testid={side} />
              {target() === side ? toast : null}
            </ToastHost>
          ))}
        </>
      );
    };

    container = mount(<App />);
    await settle();
    const count = (side: string) =>
      container!.querySelectorAll(`[data-testid="${side}"] [data-toast="true"]`)
        .length;
    expect([count('left'), count('right')]).toEqual([1, 0]);

    await click('#move');
    expect([count('left'), count('right')]).toEqual([0, 1]);
    expect(errors).toEqual([]);
  });

  it('should not warn about a toast declared without a viewport', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const mounted = mount(
      <ToastHost>
        <Toast id="unseen">Unseen</Toast>
      </ToastHost>
    );
    await settle();
    unmount(mounted);
    await settle();

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
