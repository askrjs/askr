import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { state } from '../../../src/index';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';
import { allowFrameworkWarnings } from '../../setup-env';

type Children = unknown[];

const transforms: [string, (children: Children) => unknown][] = [
  ['filter', (children) => children.filter(Boolean)],
  ['map', (children) => children.map((child) => child)],
  ['a spread with an item after', (children) => [...children, <p />]],
  ['a spread with an item before', (children) => [<p />, ...children]],
];

describe('children that a component sometimes transforms', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    // The missing-key warning is expected: these lists have no keys.
    allowFrameworkWarnings('Missing keys on');
  });

  afterEach(() => cleanup());

  /** Toggling must keep the input, starting from either side. */
  function expectKept(view: (on: boolean) => unknown, initial: boolean) {
    let on!: ReturnType<typeof state<boolean>>;
    createIsland({
      root: container,
      component: () => {
        on = state(initial);
        return view(on()) as never;
      },
    });
    flushScheduler();
    const input = container.querySelector('input')!;
    input.value = 'typed';
    for (const value of [!initial, initial, !initial]) {
      on.set(value);
      flushScheduler();
      expect(container.querySelector('input')).toBe(input);
      expect(input.value).toBe('typed');
    }
  }

  describe.each(transforms)('with %s', (_name, transform) => {
    function Box(props: { on: boolean; children?: unknown }) {
      const children = props.children as Children;
      return (
        <div>
          <h1 />
          {props.on ? transform(children) : children}
        </div>
      );
    }
    function Outer(props: { on: boolean; children?: unknown }) {
      return (
        <Box on={props.on}>
          <h2 />
          {props.children}
        </Box>
      );
    }
    function Inner(props: { on: boolean; children?: unknown }) {
      const children = props.children as Children;
      return (
        <div>
          <h1 />
          <>
            <h2 />
            {props.on ? transform(children) : children}
          </>
        </div>
      );
    }

    it.each([false, true])('should keep the input from %s', (initial) => {
      expectKept(
        (on) => (
          <Box on={on}>
            <input />
            <span />
          </Box>
        ),
        initial
      );
    });

    it.each([false, true])(
      'should keep it one JSX list deeper from %s',
      (initial) => {
        expectKept(
          (on) => (
            <Inner on={on}>
              <input />
              <span />
            </Inner>
          ),
          initial
        );
      }
    );

    it.each([false, true])(
      'should keep it through two components from %s',
      (initial) => {
        expectKept(
          (on) => (
            <Outer on={on}>
              <input />
              <span />
            </Outer>
          ),
          initial
        );
      }
    );
  });
});
