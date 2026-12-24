import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import {
  Toast,
  ToastClose,
  ToastHost,
  ToastTitle,
  ToastViewport,
} from '../../../../src/components/toast';
import { flushUpdates, mount, unmount } from '../../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  unmount(container);
  container = undefined;
  vi.useRealTimers();
});

async function settle() {
  for (let index = 0; index < 20; index += 1) await flushUpdates();
}

async function click(selector: string) {
  container!.querySelector<HTMLElement>(selector)!.click();
  await settle();
}

const titles = () =>
  [...container!.querySelectorAll('[data-toast-title="true"]')].map(
    (node) => node.textContent
  );

/** Never rerenders after mounting. */
function First() {
  return (
    <Toast id="save">
      <ToastTitle>first</ToastTitle>
      <ToastClose>Close</ToastClose>
    </Toast>
  );
}

/** Shows "first" and, on request, "second" under the same id. */
function App(props: { duration?: number }) {
  const second = state(false);
  return (
    <ToastHost duration={props.duration ?? Infinity}>
      <ToastViewport />
      <button id="show" onClick={() => second.set(true)}>
        Show
      </button>
      <button id="hide" onClick={() => second.set(false)}>
        Hide
      </button>
      <First />
      {second() ? (
        <Toast id="save">
          <ToastTitle>second</ToastTitle>
          <ToastClose>Close</ToastClose>
        </Toast>
      ) : null}
    </ToastHost>
  );
}

describe('Toast shown with an id already in use', () => {
  it('should update the open toast in place', async () => {
    container = mount(<App />);
    await settle();
    const node = container.querySelector('[data-toast="true"]');

    await click('#show');

    expect(titles()).toEqual(['second']);
    expect(container.querySelector('[data-toast="true"]')).toBe(node);
  });

  it('should show a toast that was dismissed again', async () => {
    container = mount(<App />);
    await settle();
    await click('[data-toast-close="true"]');
    expect(titles()).toEqual([]);

    await click('#show');

    expect(titles()).toEqual(['second']);
  });

  it('should give the update its full duration', async () => {
    vi.useFakeTimers();
    container = mount(<App duration={1000} />);
    await settle();
    await vi.advanceTimersByTimeAsync(800);

    await click('#show');
    await vi.advanceTimersByTimeAsync(800);
    await settle();

    expect(titles()).toEqual(['second']);
  });

  it('should go back to the toast still declared when the update is removed', async () => {
    container = mount(<App />);
    await settle();
    await click('#show');

    await click('#hide');

    expect(titles()).toEqual(['first']);
  });

  it('should stay dismissed when the update is removed', async () => {
    container = mount(<App />);
    await settle();
    await click('#show');
    await click('[data-toast-close="true"]');

    await click('#hide');

    expect(titles()).toEqual([]);
  });

  it('should leave the row to the newer toast when the older one renders', async () => {
    const Ordered = () => {
      const second = state(false);
      const count = state(0);
      return (
        <>
          <button id="show" onClick={() => second.set(true)}>
            Show
          </button>
          <button id="bump" onClick={() => count.set(count() + 1)}>
            Bump
          </button>
          {second() ? (
            <Toast key="newer" id="a">
              <ToastTitle>{`newer ${count()}`}</ToastTitle>
            </Toast>
          ) : null}
          <Toast key="older" id="a">
            <ToastTitle>{`older ${count()}`}</ToastTitle>
          </Toast>
        </>
      );
    };
    container = mount(
      <ToastHost duration={Infinity}>
        <ToastViewport />
        <Ordered />
      </ToastHost>
    );
    await settle();

    await click('#show');
    expect(titles()).toEqual(['newer 0']);

    await click('#bump');
    expect(titles()).toEqual(['newer 1']);
  });

  it('should keep a dismissed toast dismissed when its update is removed', async () => {
    container = mount(<App />);
    await settle();
    await click('[data-toast-close="true"]');
    await click('#show');

    await click('#hide');
    expect(titles()).toEqual([]);

    await click('#show');
    expect(titles()).toEqual(['second']);
  });

  it('should restore the older toast after a controlled one refused to close', async () => {
    const Refusing = () => {
      const shown = state(false);
      return (
        <>
          <button id="show" onClick={() => shown.set(true)}>
            Show
          </button>
          <button id="hide" onClick={() => shown.set(false)}>
            Hide
          </button>
          <Toast key="older" id="save">
            <ToastTitle>first</ToastTitle>
          </Toast>
          {shown() ? (
            <Toast key="newer" id="save" open onOpenChange={() => {}}>
              <ToastTitle>second</ToastTitle>
              <ToastClose>Close</ToastClose>
            </Toast>
          ) : null}
        </>
      );
    };
    container = mount(
      <ToastHost duration={Infinity}>
        <ToastViewport />
        <Refusing />
      </ToastHost>
    );
    await settle();
    await click('#show');
    await click('[data-toast-close="true"]');
    expect(titles()).toEqual(['second']);

    await click('#hide');

    expect(titles()).toEqual(['first']);
  });

  it('should not restore the older toast after the owner unmounts the closed one', async () => {
    const Owner = () => {
      const shown = state(false);
      return (
        <>
          <button id="show" onClick={() => shown.set(true)}>
            Show
          </button>
          <Toast key="older" id="save">
            <ToastTitle>first</ToastTitle>
          </Toast>
          {shown() ? (
            <Toast
              key="newer"
              id="save"
              open
              onOpenChange={(next) => shown.set(next)}
            >
              <ToastTitle>second</ToastTitle>
              <ToastClose>Close</ToastClose>
            </Toast>
          ) : null}
        </>
      );
    };
    container = mount(
      <ToastHost duration={Infinity}>
        <ToastViewport />
        <Owner />
      </ToastHost>
    );
    await settle();
    await click('#show');

    await click('[data-toast-close="true"]');

    expect(titles()).toEqual([]);
  });
});
