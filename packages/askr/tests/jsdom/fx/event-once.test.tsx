import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { state } from '@askrjs/askr';
import { debounceEvent } from '@askrjs/askr/fx';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

const search = vi.fn();

/** A wrapper created once, written as the FX reference shows it. */
function Search() {
  const [query, setQuery] = state('');
  const [debounced] = state(debounceEvent(200, () => search(query())));
  const searchLater = debounced();

  return (
    <input
      value={query()}
      onInput={(event) => {
        searchLater(event);
        setQuery((event.target as HTMLInputElement).value);
      }}
    />
  );
}

const registry = () =>
  createRouteRegistry(() => {
    route('/', Search);
  });

let dom: ReturnType<typeof createTestContainer>;

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  dom = createTestContainer();
  search.mockClear();
});

afterEach(() => {
  dom.cleanup();
  vi.useRealTimers();
});

async function hydrate(): Promise<HTMLInputElement> {
  dom.container.innerHTML = renderToString({
    url: '/',
    registry: registry(),
  });
  await hydrateSPA({ root: dom.container, registry: registry() });
  flushScheduler();
  vi.useFakeTimers();
  return dom.container.querySelector('input')!;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushScheduler();
  vi.advanceTimersByTime(1);
}

describe('an event wrapper created once with state()', () => {
  it('should survive rerenders after server rendering and hydration', async () => {
    const input = await hydrate();
    expect(search).not.toHaveBeenCalled();

    for (const value of ['a', 'as', 'ask', 'askr']) type(input, value);
    vi.advanceTimersByTime(200);
    flushScheduler();

    expect(search.mock.calls).toEqual([['askr']]);
  });

  it('should drop its pending call when the component unmounts', async () => {
    const input = await hydrate();
    type(input, 'a');
    cleanupApp(dom.container);
    vi.advanceTimersByTime(400);
    flushScheduler();

    expect(search).not.toHaveBeenCalled();
  });
});
