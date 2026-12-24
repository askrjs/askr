/**
 * Text being composed with an input method while the page hydrates is left
 * alone: writing the field would end the composition and keep its text.
 */
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { cdp, server } from 'vite-plus/test/browser';
import { state } from '@askrjs/askr';
import { debounceEvent } from '@askrjs/askr/fx';
import { hydrateSPA } from '@askrjs/askr/boot';
import { renderToStringSync } from '@askrjs/askr/ssr';
import type { JSXElement } from '@askrjs/askr/jsx-runtime';
import { routeRegistryFromTable } from '../router-test-utils';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.unstubAllGlobals();
});

type Field = HTMLInputElement | HTMLTextAreaElement;
type When = 'deferUntilIdle' | 'deferBelowFold';

/** A server-rendered field, not hydrated until `finish`. */
async function serve(
  Tag: 'input' | 'textarea',
  controlled: boolean,
  when: When,
  handler: 'field' | 'uppercasing parent' | 'debounced' = 'field'
) {
  const seen = { state: '', handled: '', set: (_next: string) => {} };
  const page = (): JSXElement => {
    const value = state('');
    seen.state = value();
    seen.set = (next) => value.set(next);
    const hear = (event: Event) => {
      seen.handled = (event.target as Field).value;
      value.set(seen.handled);
    };
    return (
      <main>
        {when === 'deferBelowFold' ? <div style="height:3000px" /> : null}
        <section
          onInput={(event: Event) => {
            if (handler !== 'uppercasing parent') return;
            value.set((event.target as Field).value.toUpperCase());
          }}
        >
          <Tag
            {...(controlled ? { value: value() } : {})}
            {...(handler === 'uppercasing parent'
              ? {}
              : {
                  onInput:
                    handler === 'debounced' ? debounceEvent(30, hear) : hear,
                })}
          />
          <output>{value()}</output>
        </section>
      </main>
    );
  };
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for('__ASKR_EXECUTION_MODEL__')
  ];
  window.history.replaceState({}, '', '/');
  const { container: root, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  root.innerHTML = renderToStringSync(page);
  let release: (() => void) | undefined;
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    release = () => callback({ didTimeout: false, timeRemaining: () => 50 });
    return 1;
  });
  const hydration = hydrateSPA({
    root,
    registry: routeRegistryFromTable([{ path: '/', handler: page }]),
    hydrate: { [when]: true, verifyMarkup: false },
  });
  if (when === 'deferUntilIdle') {
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  } else await hydration;
  const field = root.querySelector<Field>(Tag)!;
  field.focus({ preventScroll: true });
  return {
    root,
    field,
    seen,
    /** Hydrate, where no interaction with the field does. */
    async finish() {
      if (when === 'deferUntilIdle') release!();
      await hydration;
      await settle();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const CASES = (['input', 'textarea'] as const).flatMap((Tag) =>
  [true, false].flatMap((controlled) =>
    (['deferUntilIdle', 'deferBelowFold'] as const).map(
      (when) =>
        [
          `${controlled ? 'a controlled' : 'an uncontrolled'} ${Tag}`,
          when,
          Tag,
          controlled,
        ] as const
    )
  )
);

/** The DevTools protocol drives a real input method. */
describe.runIf(server.browser === 'chromium')('an input method', () => {
  const session = () =>
    cdp() as unknown as {
      send(method: string, params: object): Promise<void>;
    };
  const compose = async (text: string) => {
    await session().send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    await settle();
  };
  const commit = async (text: string) => {
    await session().send('Input.insertText', { text });
    await settle();
  };

  test.each(CASES)(
    'composing in %s across %s leaves the committed text',
    async (_name, when, Tag, controlled) => {
      const page = await serve(Tag, controlled, when);

      await compose('に');
      await page.finish();
      await compose('にほ');
      await commit('日本');

      expect(page.field.value).toBe('日本');
      expect(page.seen.handled).toBe('日本');
      expect(page.seen.state).toBe('日本');
      expect(page.root.querySelector('output')!.textContent).toBe('日本');
    }
  );

  test.each(['deferUntilIdle', 'deferBelowFold'] as const)(
    'a composition cancelled after %s leaves the text from before it',
    async (when) => {
      const page = await serve('input', true, when);
      await commit('ab');

      await compose('に');
      await page.finish();
      await compose('');

      expect(page.field.value).toBe('ab');
      expect(page.seen.state).toBe('ab');
    }
  );

  test('text typed before a composition is not written over it', async () => {
    const page = await serve('input', true, 'deferUntilIdle');
    await commit('a');

    await compose('に');
    await page.finish();
    await compose('にほ');
    await commit('日本');

    expect(page.field.value).toBe('a日本');
    expect(page.seen.state).toBe('a日本');
  });

  test.each(['deferUntilIdle', 'deferBelowFold'] as const)(
    'a value the state changed while composing is shown afterwards, with %s',
    async (when) => {
      const page = await serve('input', true, when, 'uppercasing parent');

      await compose('x');
      await page.finish();
      await compose('xy');
      await commit('xy');

      expect(page.seen.state).toBe('XY');
      expect(page.field.value).toBe('XY');
    }
  );

  test.each(['deferUntilIdle', 'deferBelowFold'] as const)(
    'text composed after a debounced handler ran is kept, with %s',
    async (when) => {
      const page = await serve('input', true, when, 'debounced');

      await compose('ab');
      await page.finish();
      await vi.waitFor(() => expect(page.seen.state).toBe('ab'));
      await compose('abcd');
      await commit('abcd');

      await vi.waitFor(() => expect(page.seen.state).toBe('abcd'));
      expect(page.field.value).toBe('abcd');
    }
  );

  test('a composition that ends before hydration is replayed', async () => {
    const page = await serve('input', true, 'deferUntilIdle');

    await compose('に');
    await commit('日本');
    await page.finish();

    expect(page.field.value).toBe('日本');
    expect(page.seen.state).toBe('日本');
  });
});

/** What any engine can show: no value is written while composition lasts. */
test.each(['deferUntilIdle', 'deferBelowFold'] as const)(
  'hydration writes no value into a field that is composing, with %s',
  async (when) => {
    const page = await serve('input', true, when);
    const { field } = page;
    const proto = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )!;
    const written: string[] = [];
    Object.defineProperty(field, 'value', {
      get: () => proto.get!.call(field),
      set: (next: string) => {
        written.push(next);
        proto.set!.call(field, next);
      },
    });

    field.dispatchEvent(
      new CompositionEvent('compositionstart', { bubbles: true })
    );
    proto.set!.call(field, 'に');
    field.dispatchEvent(
      new InputEvent('input', { bubbles: true, isComposing: true })
    );
    await page.finish();

    expect(written).toEqual([]);
    expect(page.seen.state).toBe('に');

    field.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true })
    );
    await settle();
    expect(field.value).toBe('に');
  }
);

/** A composition the browser drops need not say that it ended. */
test.each([
  ['the field loses focus', (field: Field) => field.blur()],
  [
    'ordinary input follows',
    (field: Field) =>
      field.dispatchEvent(new InputEvent('input', { bubbles: true })),
  ],
])('a composition is over once %s', async (_name, drop) => {
  const page = await serve('input', true, 'deferUntilIdle');
  const { field } = page;
  field.dispatchEvent(
    new CompositionEvent('compositionstart', { bubbles: true })
  );
  field.value = 'に';
  field.dispatchEvent(
    new InputEvent('input', { bubbles: true, isComposing: true })
  );
  await page.finish();

  drop(field);
  await settle();
  page.seen.set('');
  await settle();

  expect(field.value).toBe('');
});
