import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import type { JSXElement } from '../../../src/common/jsx';
import { logger } from '../../../src/common/logger';
import { ErrorBoundary } from '../../../src/components';
import {
  definePortal,
  _resetDefaultPortal,
  Portal,
} from '../../../src/foundations/structures/portal';
import { state } from '../../../src/index';
import { task, watch } from '../../../src/resources';
import { createIsland } from '../../../test-utils/render/create-island';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

/**
 * Portals must not change what an error does. Every case runs one chain of
 * portals (P) and error boundaries (B), outermost first, around a failing
 * component, and the same chain with the portals taken out.
 */

/** What was reported, in order. */
let log: string[] = [];
let set: (value: number) => void;

function message(error: unknown): string {
  return error instanceof AggregateError
    ? error.errors.map(message).join('+')
    : error instanceof Error
      ? error.message
      : String(error);
}

function Boom(): never {
  throw new Error('boom');
}

function Task(props: { run: () => unknown }) {
  task(props.run as () => void);
  return null;
}

const sources = {
  'a later render': (value: number) => {
    if (value === 1) throw new Error('boom');
    return <b>{value}</b>;
  },
  'the first render of new content': (value: number) =>
    value === 1 ? <Boom /> : <b>{value}</b>,
  'a function child': (_: number, read: () => number) => (
    <b>
      {() => {
        if (read() === 1) throw new Error('boom');
        return read();
      }}
    </b>
  ),
  'a bound prop': (value: number, read: () => number) => (
    <b
      title={() => {
        if (read() === 1) throw new Error('boom');
        return String(read());
      }}
    >
      {value}
    </b>
  ),
  'a ref': (value: number) => (
    <b>
      {value}
      {value === 1 ? (
        <i
          ref={(el: Element | null) => {
            if (el) throw new Error('boom');
          }}
        />
      ) : null}
    </b>
  ),
  'an effect': (value: number) => (
    <b>
      {value}
      {value === 1 ? (
        <Task
          run={() => {
            throw new Error('boom');
          }}
        />
      ) : null}
    </b>
  ),
  'an async effect': (value: number) => (
    <b>
      {value}
      {value === 1 ? (
        <Task run={() => Promise.reject(new Error('boom'))} />
      ) : null}
    </b>
  ),
  'a watcher': (value: number, read: () => number) => {
    watch(read, (next) => {
      if (next === 1) throw new Error('boom');
    });
    return <b>{value}</b>;
  },
  'an event handler': (value: number) => (
    <b
      onClick={() => {
        throw new Error('boom');
      }}
    >
      {value}
    </b>
  ),
  'a cleanup': (value: number) => (
    <b>
      {value}
      {value === 0 ? (
        <Task
          run={() => () => {
            throw new Error('boom');
          }}
        />
      ) : null}
    </b>
  ),
} satisfies Record<
  string,
  (value: number, read: () => number) => JSXElement | null
>;

type Source = keyof typeof sources;

function Subject(props: { source: Source }) {
  const value = state(0);
  set = value.set;
  return sources[props.source](value(), value);
}

/** Wrap `leaf` in the layers of `chain`, outermost first. */
function build(chain: string, leaf: JSXElement): JSXElement {
  let node = leaf;
  for (let index = chain.length - 1; index >= 0; index--) {
    const inner = node;
    const name = chain.slice(0, index).replaceAll('P', '').length;
    if (chain[index] === 'B') {
      node = (
        <ErrorBoundary
          fallback={<em>failed {name}</em>}
          onError={(error) => log.push(`caught by ${name}: ${message(error)}`)}
        >
          {inner}
        </ErrorBoundary>
      );
    } else {
      const Target = definePortal<JSXElement>();
      const Level = () => (
        <>
          <Target.render>{inner}</Target.render>
          <Target />
        </>
      );
      node = <Level />;
    }
  }
  return node;
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn++) {
    try {
      flushScheduler();
    } catch (error) {
      log.push(`thrown: ${message(error)}`);
    }
    await Promise.resolve();
  }
}

/** Fail, then succeed, and record the page and the reports after each step. */
async function run(chain: string, source: Source) {
  const { container, cleanup } = createTestContainer();
  log = [];
  const tree = build(chain, <Subject source={source} />);
  const steps: Array<{ page: string; log: string[] }> = [];
  const record = () => {
    steps.push({ page: container.innerHTML, log });
    log = [];
  };
  try {
    createIsland({
      root: container,
      component: () => (
        <div>
          <s>before</s>
          {tree}
          <s>after</s>
        </div>
      ),
    });
    await settle();
    record();
    set(1);
    await settle();
    container.querySelector('b')?.dispatchEvent(new MouseEvent('click'));
    await settle();
    record();
    set(2);
    await settle();
    record();
  } finally {
    cleanup();
    await settle();
  }
  return steps;
}

/** Every chain of up to four layers that has at least one portal. */
const chains = [1, 2, 3, 4].flatMap((length) =>
  Array.from({ length: 1 << length }, (_, bits) =>
    Array.from({ length }, (_, at) => (bits & (1 << at) ? 'P' : 'B')).join('')
  ).filter((chain) => chain.includes('P'))
);

describe('errors in portal content', () => {
  beforeEach(() => {
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation((...args: unknown[]) => {
      log.push(args.map(message).join(' '));
    });
    vi.stubGlobal('reportError', (error: unknown) => {
      log.push(`reported: ${message(error)}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  for (const source of Object.keys(sources) as Source[]) {
    it(
      `should treat a failure in ${source} as it does without portals`,
      { timeout: 60_000 },
      async () => {
        const differences: string[] = [];
        for (const chain of chains) {
          const plain = await run(chain.replaceAll('P', ''), source);
          const portals = await run(chain, source);
          if (JSON.stringify(portals) !== JSON.stringify(plain)) {
            differences.push(
              `${chain}\n  want ${JSON.stringify(plain)}\n  got  ${JSON.stringify(portals)}`
            );
          }
        }
        expect(differences.join('\n')).toBe('');
      }
    );
  }
});

/** Portals whose hosts are apart from their writers. */
function portals(depth: number) {
  const list = Array.from({ length: depth }, () => definePortal<JSXElement>());
  /** Write `content` through `depth` portals; the innermost write is first. */
  const write = (content: JSXElement): JSXElement => {
    let node = content;
    for (let index = depth - 1; index >= 0; index--) {
      const Target = list[index]!;
      const inner = node;
      const Writer = () => (
        <>
          <Target.render>{inner}</Target.render>
          <Target />
        </>
      );
      node = <Writer />;
    }
    return node;
  };
  return write;
}

const DEPTHS = [0, 1, 2, 3];

async function mount(component: () => JSXElement) {
  const { container, cleanup } = createTestContainer();
  try {
    createIsland({ root: container, component });
  } catch (error) {
    log.push(`thrown: ${message(error)}`);
  }
  await settle();
  return {
    container,
    text: () => container.textContent,
    async dispose() {
      cleanup();
      await settle();
    },
  };
}

/** Run `scenario` at each depth and expect what it observes without portals. */
async function expectSameAsWithoutPortals(
  scenario: (write: (content: JSXElement) => JSXElement) => Promise<unknown>
) {
  log = [];
  const plain = await scenario(portals(0));
  for (const depth of DEPTHS.slice(1)) {
    log = [];
    expect(await scenario(portals(depth)), `depth ${depth}`).toEqual(plain);
  }
  return plain;
}

function take(): string[] {
  const taken = log;
  log = [];
  return taken;
}

function Failing(props: { when: () => boolean; name?: string }) {
  if (props.when()) throw new Error(`boom ${props.name ?? ''}`.trim());
  return <b>{props.name ?? 'ok'}</b>;
}

describe('errors in portal content, over time', () => {
  beforeEach(() => {
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation((...args: unknown[]) => {
      log.push(args.map(message).join(' '));
    });
    vi.stubGlobal('reportError', (error: unknown) => {
      log.push(`reported: ${message(error)}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('should show the content again after a boundary is reset', async () => {
    const seen = await expectSameAsWithoutPortals(async (write) => {
      let failing = true;
      let reset!: () => void;
      const tree = write(<Failing when={() => failing} />);
      const app = await mount(() => (
        <ErrorBoundary
          fallback={(_, again) => {
            reset = again;
            return <em>failed</em>;
          }}
        >
          {tree}
        </ErrorBoundary>
      ));
      const steps = [app.text(), take()];
      reset();
      await settle();
      steps.push(app.text(), take());
      failing = false;
      reset();
      await settle();
      steps.push(app.text(), take());
      await app.dispose();
      return steps;
    });
    expect(seen).toMatchObject(['failed', {}, 'failed', {}, 'ok', []]);
  });

  it('should pass an error on when the fallback throws', async () => {
    const seen = await expectSameAsWithoutPortals(async (write) => {
      let set!: (value: number) => void;
      function Subject() {
        const value = state(0);
        set = value.set;
        return <Failing when={() => value() === 1} />;
      }
      function Broken(): never {
        throw new Error('fallback');
      }
      const tree = write(<Subject />);
      const app = await mount(() => (
        <ErrorBoundary fallback={<em>outer</em>}>
          <ErrorBoundary fallback={<Broken />}>{tree}</ErrorBoundary>
        </ErrorBoundary>
      ));
      set(1);
      await settle();
      const steps = [app.text(), take()];
      set(2);
      await settle();
      steps.push(app.text(), take());
      await app.dispose();
      return steps;
    });
    expect(seen).toMatchObject(['outer', {}, 'outer', []]);
  });

  it('should recover when the only fallback throws', async () => {
    await expectSameAsWithoutPortals(async (write) => {
      let set!: (value: number) => void;
      function Subject() {
        const value = state(0);
        set = value.set;
        return <Failing when={() => value() === 1} name={String(value())} />;
      }
      function Broken(): never {
        throw new Error('fallback');
      }
      const tree = write(<Subject />);
      const app = await mount(() => (
        <ErrorBoundary fallback={<Broken />}>{tree}</ErrorBoundary>
      ));
      set(1);
      await settle();
      const steps = [app.text(), take()];
      set(2);
      await settle();
      steps.push(app.text(), take());
      await app.dispose();
      return steps;
    });
  });

  it('should remove content that failed, and write it again', async () => {
    await expectSameAsWithoutPortals(async (write) => {
      let set!: (value: number) => void;
      let show!: (value: boolean) => void;
      function Subject() {
        const value = state(0);
        set = value.set;
        return <Failing when={() => value() === 1} name={String(value())} />;
      }
      const tree = write(<Subject />);
      function App() {
        const open = state(true);
        show = open.set;
        return <div>{open() ? tree : 'closed'}</div>;
      }
      const app = await mount(() => <App />);
      const steps: unknown[] = [];
      for (const change of [
        () => set(1),
        () => show(false),
        () => show(true),
        () => set(2),
      ]) {
        change();
        await settle();
        steps.push(app.text(), take());
      }
      await app.dispose();
      return steps;
    });
  });

  it('should report a failure in the first render once', async () => {
    await expectSameAsWithoutPortals(async (write) => {
      const tree = write(<Failing when={() => true} />);
      const app = await mount(() => (
        <ErrorBoundary fallback={<em>failed</em>}>{tree}</ErrorBoundary>
      ));
      const steps = [app.text(), take()];
      await app.dispose();
      return steps;
    });
  });

  it.each([1, 2, 3])(
    'should deliver the failures of two writers to one boundary (depth %i)',
    async (depth) => {
      log = [];
      const Target = definePortal<JSXElement>();
      let set!: (value: number) => void;
      function Subject(props: { name: string }) {
        return <Failing when={() => value!() === 1} name={props.name} />;
      }
      let value: (() => number) | undefined;
      let write = <Target.render>{<Subject name="a" />}</Target.render>;
      for (let level = 1; level < depth; level++) write = portals(1)(write);
      function App() {
        const current = state(0);
        value = current;
        set = current.set;
        return (
          <ErrorBoundary fallback={<em>outer</em>}>
            <ErrorBoundary
              fallback={<em>inner</em>}
              onError={(error) => log.push(`inner got ${message(error)}`)}
            >
              {write}
              <Target.render>{<Subject name="b" />}</Target.render>
            </ErrorBoundary>
            <Target />
          </ErrorBoundary>
        );
      }
      const app = await mount(() => <App />);
      take();
      set(1);
      await settle();
      expect(app.text()).toBe('inner');
      expect(take()[0]).toMatch(/^inner got boom/);
      await app.dispose();
    }
  );

  it('should use the writer boundary when the host has another', async () => {
    for (const depth of DEPTHS.slice(1)) {
      log = [];
      const list = Array.from({ length: depth }, () =>
        definePortal<JSXElement>()
      );
      let set!: (value: number) => void;
      function Subject() {
        const value = state(0);
        set = value.set;
        return <Failing when={() => value() === 1} name={String(value())} />;
      }
      // Each host is in the content of the next portal out, behind its own
      // boundary, which is nearest only when no writer has one.
      let node: JSXElement = <Subject />;
      for (let index = depth - 1; index >= 0; index--) {
        const Target = list[index]!;
        const inner = node;
        node = <Target.render>{inner}</Target.render>;
      }
      const tree = node;
      const hosts = list.map((Target, index) => (
        <ErrorBoundary key={index} fallback={<em>host</em>}>
          <Target />
        </ErrorBoundary>
      ));
      const app = await mount(() => (
        <>
          <ErrorBoundary fallback={<em>writer</em>}>{tree}</ErrorBoundary>
          {hosts}
        </>
      ));
      set(1);
      await settle();
      expect(app.text(), `depth ${depth}`).toBe('writer');
      expect(take()).toEqual([
        '[Askr] ErrorBoundary caught render error: boom 1',
      ]);
      await app.dispose();
    }
  });

  it.each([1, 2, 3])(
    'should follow a new host after a failure, or wait for one (depth %i)',
    async (depth) => {
      log = [];
      const Target = definePortal<JSXElement>();
      let set!: (value: number) => void;
      let place!: (value: string) => void;
      let read!: () => number;
      // The state is the writer's: content is new at every host.
      function Subject() {
        return <Failing when={() => read() === 1} name={String(read())} />;
      }
      let node = <Target.render>{<Subject />}</Target.render>;
      for (let level = 1; level < depth; level++) node = portals(1)(node);
      const tree = node;
      function App() {
        const value = state(0);
        read = value;
        set = value.set;
        // A later write renders the App again, after its discarded renders.
        value();
        const where = state('left');
        place = where.set;
        return (
          <>
            {tree}
            <i>{where() === 'left' ? <Target /> : null}</i>
            <u>{where() === 'right' ? <Target /> : null}</u>
          </>
        );
      }
      const app = await mount(() => <App />);
      const page = () => app.container.innerHTML;
      set(1);
      await settle();
      expect(take()).toEqual(['thrown: boom 1']);
      expect(page()).toContain('<i><b>0</b></i>');
      // The new host renders the content anew, which fails again.
      place('right');
      await settle();
      expect(take()).toEqual(['thrown: boom 1']);
      set(2);
      await settle();
      expect(page()).toContain('<u><b>2</b></u>');
      place('nowhere');
      await settle();
      set(3);
      await settle();
      expect(app.text()).toBe('');
      place('left');
      await settle();
      expect(page()).toContain('<i><b>3</b></i>');
      expect(take()).toEqual([]);
      await app.dispose();
    }
  );

  it('should report default portal errors like errors outside it', async () => {
    await expectSameAsWithoutPortals(async (write) => {
      let set!: (value: number) => void;
      function Subject() {
        const value = state(0);
        set = value.set;
        return <Failing when={() => value() === 1} name={String(value())} />;
      }
      // The root appends the default host; the outer writes add named ones.
      const tree = write(
        <Portal>
          <Subject />
        </Portal>
      );
      const app = await mount(() => <div>{tree}</div>);
      const steps: unknown[] = [];
      for (const value of [1, 2]) {
        set(value);
        await settle();
        steps.push(app.text(), take());
      }
      await app.dispose();
      return steps;
    });
  });
});

describe('several writers failing in one host render', () => {
  beforeEach(() => {
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([1, 2, 3])(
    'should keep every failure at the nearest boundary (depth %i)',
    async (depth) => {
      log = [];
      const Target = definePortal<JSXElement>();
      let show!: (value: boolean) => void;
      let reset!: () => void;
      let failing = true;
      const writes = portals(depth - 1)(
        <>
          <Target.render>
            <Failing when={() => failing} name="a" />
          </Target.render>
          <Target.render>
            <Failing when={() => failing} name="b" />
          </Target.render>
        </>
      );
      function App() {
        const open = state(false);
        show = open.set;
        return (
          <ErrorBoundary
            fallback={<em>outer</em>}
            onError={(error) => log.push(`outer got ${message(error)}`)}
          >
            <ErrorBoundary
              fallback={(error, again) => {
                reset = again;
                return <em>inner {message(error)}</em>;
              }}
              onError={(error) => log.push(`inner got ${message(error)}`)}
            >
              {writes}
            </ErrorBoundary>
            {open() ? <Target /> : null}
          </ErrorBoundary>
        );
      }
      const app = await mount(() => <App />);
      // The host mounts after both writes, and renders them together.
      show(true);
      await settle();
      expect(take()).toEqual(['inner got boom a', 'inner got boom b']);
      expect(app.text()).toBe('inner boom a');
      failing = false;
      reset();
      await settle();
      expect(app.text()).toBe('ab');
      expect(take()).toEqual([]);
      await app.dispose();
    }
  );
});

describe('portals after a failure', () => {
  beforeEach(() => {
    _resetDefaultPortal();
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.stubGlobal('reportError', (error: unknown) => {
      log.push(`reported: ${message(error)}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('should report a later failure after a fallback threw', async () => {
    log = [];
    const Target = definePortal<JSXElement>();
    let fail!: (value: boolean) => void;
    let add!: (value: boolean) => void;
    function Broken(): never {
      throw new Error('fallback');
    }
    function First() {
      const failing = state(false);
      fail = failing.set;
      return <Failing when={() => failing()} name="a" />;
    }
    function Second() {
      const added = state(false);
      add = added.set;
      return added() ? (
        <Target.render>
          <Failing when={() => true} name="c" />
        </Target.render>
      ) : null;
    }
    const app = await mount(() => (
      <>
        <ErrorBoundary fallback={<Broken />}>
          <Target.render>
            <First />
          </Target.render>
          <Second />
        </ErrorBoundary>
        <Target />
      </>
    ));
    fail(true);
    await settle();
    expect(take()).toEqual(['thrown: fallback']);
    add(true);
    await settle();
    expect(take()).toEqual(['thrown: boom c']);
    await app.dispose();
  });

  it.each([
    [
      'mount effect',
      (_: () => boolean) => (
        <Task
          run={() => {
            throw new Error('boom');
          }}
        />
      ),
      false,
    ],
    [
      'bound prop',
      (fails: () => boolean) => (
        <i
          title={() => {
            if (fails()) throw new Error('boom');
            return 'ok';
          }}
        />
      ),
      true,
    ],
  ])(
    'should render later writes after a failed %s',
    async (_, broken, later) => {
      log = [];
      const Target = definePortal<JSXElement>();
      let write!: (value: string) => void;
      let fail!: () => void;
      function App() {
        const value = state('broken');
        // `later` is fixed for the test, so the hook order is too.
        const failing = later ? state(false) : null;
        write = value.set;
        fail = () => failing!.set(true);
        return (
          <>
            <Target.render>
              {value() === 'broken' ? broken(failing!) : <b>{value()}</b>}
            </Target.render>
            <Target />
          </>
        );
      }
      const app = await mount(() => <App />);
      if (later) fail();
      await settle();
      take();
      write('next');
      await settle();
      expect(app.text()).toBe('next');
      expect(take()).toEqual([]);
      await app.dispose();
    }
  );

  it('should give a host boundary only what fails as the host renders', async () => {
    log = [];
    const Target = definePortal<JSXElement>();
    let set!: (value: number) => void;
    function Subject(props: { first: number }) {
      const value = state(props.first);
      set = value.set;
      return <Failing when={() => value() === 1} name={String(value())} />;
    }
    for (const first of [1, 0]) {
      const app = await mount(() => (
        <>
          <Target.render>
            <Subject first={first} />
          </Target.render>
          <ErrorBoundary fallback={<em>host</em>}>
            <Target />
          </ErrorBoundary>
        </>
      ));
      if (first === 1) {
        expect(app.text()).toBe('host');
        expect(take()).toEqual([]);
      } else {
        set(1);
        await settle();
        expect(app.text()).toBe('0');
        expect(take()).toEqual(['thrown: boom 1']);
      }
      await app.dispose();
    }
  });
});
