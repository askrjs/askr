import { afterEach, describe, expect, test } from 'vite-plus/test';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { DefaultPortal, Portal } from '@askrjs/askr/foundations';

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function attach<T extends Element>(element: T): T {
  document.body.appendChild(element);
  cleanups.push(() => element.remove());
  return element;
}

/** Places the app has no root of its own in. */
const places = {
  'a closed shadow root': () =>
    attach(document.createElement('div')).attachShadow({ mode: 'closed' }),
  'an iframe': () =>
    attach(document.createElement('iframe')).contentDocument!.body,
};

/** Show `content` through a portal whose host the app has moved to `place`. */
async function portal(
  place: Node,
  content: () => unknown
): Promise<HTMLElement> {
  const root = attach(document.createElement('div'));
  let holder: HTMLElement | undefined;
  createIsland({
    root,
    component: () => (
      <>
        <div
          ref={(element: HTMLElement | null) => {
            if (!element || holder) return;
            holder = element;
            place.appendChild(element);
          }}
        >
          <DefaultPortal />
        </div>
        <Portal>{content() as never}</Portal>
      </>
    ),
  });
  cleanups.push(() => cleanupApp(root));
  await tick();
  return holder!;
}

/** Fire what a browser fires for a visitor's change to `control`. */
function change(control: Element): void {
  const View = control.ownerDocument.defaultView!.Event;
  control.dispatchEvent(new View('input', { bubbles: true, composed: true }));
  control.dispatchEvent(new View('change', { bubbles: true }));
}

describe.each(Object.entries(places))(
  'a controlled field that a portal shows in %s',
  (_name, create) => {
    test.each(['onChange', 'onChangeCapture', 'onInputCapture'])(
      'should show its value again when its %s handler refuses text',
      async (handler) => {
        const heard: string[] = [];
        const holder = await portal(create(), () => (
          <input
            value="12"
            {...{
              [handler]: (event: Event) =>
                heard.push((event.target as HTMLInputElement).value),
            }}
          />
        ));
        const input = holder.querySelector('input')!;
        input.value = '12x';
        change(input);
        await tick();
        expect(heard).toEqual(['12x']);
        expect(input.value).toBe('12');
      }
    );

    test('should show its checked state and selection again', async () => {
      const holder = await portal(create(), () => (
        <>
          <input type="checkbox" checked={false} onChange={() => {}} />
          <select value="a" onChange={() => {}}>
            <option value="a">a</option>
            <option value="b">b</option>
          </select>
        </>
      ));
      const box = holder.querySelector('input')!;
      const select = holder.querySelector('select')!;
      box.checked = true;
      change(box);
      select.value = 'b';
      change(select);
      await tick();
      expect(box.checked).toBe(false);
      expect(select.value).toBe('a');
    });

    test('should show its value again when an event is dispatched again', async () => {
      const holder = await portal(create(), () => (
        <input value="12" onChange={() => {}} />
      ));
      const input = holder.querySelector('input')!;
      const View = input.ownerDocument.defaultView!.Event;
      const event = new View('change', { bubbles: true });
      for (const text of ['12x', '12y']) {
        input.value = text;
        input.dispatchEvent(event);
        await tick();
        expect(input.value).toBe('12');
      }
    });

    // The app has no root there to hear the event, so nothing refuses it.
    test('should keep text that no handler has heard', async () => {
      const heard: string[] = [];
      const holder = await portal(create(), () => (
        <input value="12" onInput={() => heard.push('input')} />
      ));
      const input = holder.querySelector('input')!;
      input.value = '12x';
      change(input);
      await tick();
      expect(heard).toEqual([]);
      expect(input.value).toBe('12x');
    });
  }
);
