import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import {
  Toast,
  ToastHost,
  ToastTitle,
  ToastViewport,
} from '../../../../src/components/toast';
import { flushUpdates, mount, unmount } from '../../test-utils';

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
  for (let index = 0; index < 20; index += 1) await flushUpdates();
}

const ids = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

const shown = () =>
  [...container!.querySelectorAll('[data-toast="true"]')].map(
    (node) => node.textContent
  );

let setIds!: (next: string[]) => void;

function Toasts(props: { initial: string[] }) {
  const list = state(props.initial);
  setIds = (next) => list.set(next);
  return (
    <For each={list} by={(id) => id}>
      {(id) => (
        <Toast key={id} id={id}>
          <ToastTitle>{id}</ToastTitle>
        </Toast>
      )}
    </For>
  );
}

function App(props: { initial: string[]; duration?: number }) {
  return (
    <ToastHost duration={props.duration ?? Infinity}>
      <ToastViewport />
      <Toasts initial={props.initial} />
    </ToastHost>
  );
}

describe('many toasts in one update', () => {
  for (const count of [1, 51, 500, 2000]) {
    it(`should show ${count} toasts in the order they were written`, async () => {
      container = mount(<App initial={ids('a', count)} />);
      await settle();
      expect(errors).toEqual([]);
      expect(shown()).toEqual(ids('a', count));
    }, 30_000);
  }

  it('should add, replace and remove many toasts after mount', async () => {
    container = mount(<App initial={[]} />);
    await settle();

    for (const next of [ids('a', 500), ids('b', 500), []]) {
      setIds(next);
      await settle();
      expect(shown()).toEqual(next);
    }
    expect(errors).toEqual([]);
  }, 30_000);

  it('should not show toasts added and removed in the same update', async () => {
    container = mount(<App initial={['kept']} />);
    await settle();

    setIds(['kept', ...ids('a', 100)]);
    setIds(['kept']);
    await settle();

    expect(shown()).toEqual(['kept']);
    expect(errors).toEqual([]);
  });

  it('should drop toasts removed before the host has listed them', async () => {
    container = mount(<App initial={[]} />);
    await settle();

    setIds(ids('a', 100));
    await Promise.resolve();
    setIds([]);
    await settle();

    expect(shown()).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('should keep the place of a toast that is mounted again', async () => {
    let setWrapped!: (next: boolean) => void;
    function First() {
      const wrapped = state(false);
      setWrapped = (next) => wrapped.set(next);
      const toast = (
        <Toast id="first">
          <ToastTitle>{wrapped() ? 'first again' : 'first'}</ToastTitle>
        </Toast>
      );
      return wrapped() ? <section>{toast}</section> : <div>{toast}</div>;
    }
    container = mount(
      <ToastHost duration={Infinity}>
        <ToastViewport />
        <First />
        <Toast id="second">
          <ToastTitle>second</ToastTitle>
        </Toast>
      </ToastHost>
    );
    await settle();
    expect(shown()).toEqual(['first', 'second']);

    setWrapped(true);
    await settle();
    expect(shown()).toEqual(['first again', 'second']);

    setWrapped(false);
    await settle();
    expect(shown()).toEqual(['first', 'second']);
    expect(errors).toEqual([]);
  });

  it('should time out each toast and pause the hovered one', async () => {
    vi.useFakeTimers();
    container = mount(<App initial={ids('a', 60)} duration={100} />);
    await settle();

    const hovered = container.querySelectorAll('[data-toast="true"]')[55];
    hovered.dispatchEvent(new Event('pointerenter'));
    await vi.advanceTimersByTimeAsync(100);
    await settle();
    expect(shown()).toEqual(['a55']);

    hovered.dispatchEvent(new Event('pointerleave'));
    await vi.advanceTimersByTimeAsync(100);
    await settle();
    expect(shown()).toEqual([]);
    expect(errors).toEqual([]);
  });
});
