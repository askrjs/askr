/**
 * Random writers, boundaries, failures, resets and unmounting, checked against
 * a model of what the page shows.
 */
import { describe, expect, it, vi } from 'vite-plus/test';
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

const WRITERS = 3;

function random(seed: number): () => number {
  return () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
}

describe('random portal failures', () => {
  it('should show what the model shows', () => {
    allowFrameworkWarnings('Unused state variable');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (let seed = 1; seed <= 300; seed++) run(seed);
    vi.restoreAllMocks();
  });
});

function run(seed: number): void {
  const next = random(seed);
  const flip = () => next() < 0.5;
  const named = flip();
  const binding = flip();
  const hostBoundary = next() < 0.8;
  const writerBoundary = Array.from({ length: WRITERS }, () => next() < 0.3);

  const mounted = Array.from({ length: WRITERS }, flip);
  const failing: boolean[] = Array(WRITERS).fill(false);
  const caught: boolean[] = Array(WRITERS).fill(false);
  let hosted = true;
  let hostCaught = false;
  // After an error that no boundary takes, what stays on the page is open, so
  // the sequence ends there.
  let unsettled = false;

  const resets = new Map<string, () => void>();
  const fallback = (name: string) => (_error: unknown, reset: () => void) => {
    resets.set(name, reset);
    return <u>{name}</u>;
  };

  let host!: Cell<boolean>;
  const mounts: Cell<boolean>[] = [];
  const failures: Cell<boolean>[] = [];
  const Named = definePortal();

  function Bomb(props: { at: number; on: boolean }) {
    if (props.on) throw new Error(`boom ${props.at}`);
    return <b>{`w${props.at}`}</b>;
  }
  function Bound(props: { at: number; on: () => boolean }) {
    return (
      <b
        title={() => {
          if (props.on()) throw new Error(`boom ${props.at}`);
          return 'fine';
        }}
      >{`w${props.at}`}</b>
    );
  }
  function Writer(props: { at: number }) {
    const failed = failures[props.at]!;
    const content = binding ? (
      <Bound at={props.at} on={failed} />
    ) : (
      <Bomb at={props.at} on={failed()} />
    );
    return named ? (
      Named.render({ children: content })
    ) : (
      <Portal>{content}</Portal>
    );
  }
  const Host = () => (named ? <Named /> : <DefaultPortal />);

  const target = createTestContainer();
  createIsland({
    root: target.container,
    component: () => {
      host = state(hosted);
      for (let at = 0; at < WRITERS; at++) {
        mounts[at] = state(mounted[at]!);
        failures[at] = state(false);
      }
      return (
        <div>
          {host() ? (
            hostBoundary ? (
              <ErrorBoundary fallback={fallback('host')}>
                <Host />
              </ErrorBoundary>
            ) : (
              <Host />
            )
          ) : null}
          {mounts.map((mount, at) =>
            !mount() ? null : writerBoundary[at] ? (
              <ErrorBoundary key={at} fallback={fallback(`w${at}`)}>
                <Writer at={at} />
              </ErrorBoundary>
            ) : (
              <Writer key={at} at={at} />
            )
          )}
        </div>
      ) as never;
    },
  });

  const log: string[] = [];
  const where = () =>
    `seed ${seed} (${named ? 'named' : 'default'}, ${binding ? 'binding' : 'render'}, host boundary ${hostBoundary}, writer boundaries ${writerBoundary}): ${log.join('; ')}`;

  const writing = (at: number) => mounted[at] && !caught[at];
  /** Whether some host renders the content. */
  const displayed = () => (hosted ? !hostCaught : !named);

  /**
   * Writer boundaries whose content began to fail as the host's boundary did:
   * which of them heard first depends on the order of the writes.
   */
  let either: number[] = [];

  /** What the failures on the page lead to. */
  function settle(): boolean {
    either = [];
    if (!displayed()) return false;
    for (let at = 0; at < WRITERS; at++) {
      if (writing(at) && failing[at] && writerBoundary[at]) {
        caught[at] = true;
        either.push(at);
      }
    }
    const open = failing.some((fails, at) => fails && writing(at));
    if (!open) return false;
    if (hosted && hostBoundary) {
      hostCaught = true;
      return false;
    }
    return true;
  }

  function step(describe: string, change: () => void): void {
    log.push(describe);
    let thrown: unknown;
    try {
      change();
      flushScheduler();
    } catch (error) {
      thrown = error;
    }
    unsettled = settle();
    if (unsettled) return;
    expect(thrown, where()).toBeUndefined();
    const shown = Array.from(
      target.container.querySelectorAll('b, u'),
      (el) => el.textContent
    );
    if (hosted && hostCaught) {
      for (const at of either) caught[at] = shown.includes(`w${at}`);
    }
    const expected: string[] = [];
    if (hosted && hostCaught) expected.push('host');
    if (displayed()) {
      for (let at = 0; at < WRITERS; at++) {
        if (writing(at)) expected.push(`w${at}`);
      }
    }
    for (let at = 0; at < WRITERS; at++) {
      if (mounted[at] && caught[at]) expected.push(`w${at}`);
    }
    expect(shown.sort(), where()).toEqual(expected.sort());
  }

  step('start', () => {});
  for (let count = 0; count < 14 && !unsettled; count++) {
    const at = Math.floor(next() * WRITERS);
    const choice = next();
    if (choice < 0.35) {
      failing[at] = !failing[at];
      step(`fail ${at} ${failing[at]}`, () => failures[at]!.set(failing[at]!));
    } else if (choice < 0.55) {
      mounted[at] = !mounted[at];
      caught[at] = false;
      step(`mount ${at} ${mounted[at]}`, () => mounts[at]!.set(mounted[at]!));
    } else if (choice < 0.7) {
      hosted = !hosted;
      hostCaught = false;
      step(`host ${hosted}`, () => host.set(hosted));
    } else if (hosted && hostCaught) {
      hostCaught = false;
      step('reset host', () => resets.get('host')!());
    } else if (mounted[at] && caught[at]) {
      caught[at] = false;
      step(`reset ${at}`, () => resets.get(`w${at}`)!());
    }
  }

  try {
    target.cleanup();
    flushScheduler();
  } catch {
    // Failing content may be reported once more on the way out.
  }
}
