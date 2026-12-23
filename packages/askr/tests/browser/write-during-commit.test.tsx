import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { defineScope, readScope, state } from '@askrjs/askr';
import { cleanupApp, createSPA } from '@askrjs/askr/boot';
import {
  createRouteRegistry,
  group,
  navigate,
  route,
} from '@askrjs/askr/router';
import { flush } from '@askrjs/askr/testing';

// Real focus and blur. Chromium also blurs a focused element as it is removed;
// Firefox and WebKit do not.
const blursOnRemoval = () => {
  const input = document.body.appendChild(document.createElement('input'));
  let blurs = 0;
  input.onblur = () => blurs++;
  input.focus();
  input.remove();
  return blurs;
};

let originalUrl = '';
let root: HTMLElement;

beforeEach(() => {
  originalUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState({}, '', '/');
  root = document.body.appendChild(document.createElement('div'));
});

afterEach(() => {
  cleanupApp(root);
  root.remove();
  window.history.replaceState({}, '', originalUrl);
});

const focus = (el: Element | null) => (el as HTMLElement | null)?.focus();
const text = () => root.querySelector('[data-out]')?.textContent;
const mount = async (component: () => unknown) => {
  await createSPA({
    root,
    registry: createRouteRegistry(() => route('/', component as never)),
  });
  flush();
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a focus write from the first mount is shown', async () => {
  let bump!: () => void;
  function App() {
    const focused = state(false);
    const count = state(0);
    bump = () => count.set(count() + 1);
    return (
      <div>
        <input ref={focus} onFocus={() => focused.set(true)} />
        <p data-out="true">{`${focused()} ${count()}`}</p>
      </div>
    );
  }
  await mount(App);
  expect(text()).toBe('true 0');
  bump();
  flush();
  expect(text()).toBe('true 1');
});

test('a blur write from the page that is left reaches the next page', async () => {
  const Left = defineScope<() => string>(() => 'none');
  let bump!: () => void;
  let departedRenders = 0;
  function Shell({ children }: { children?: unknown }) {
    const left = state('no');
    const count = state(0);
    bump = () => count.set(count() + 1);
    const value = () => `${left()} ${count()}`;
    return (
      <Left value={value}>
        <main data-left={left()}>
          <LeftContext onLeft={() => left.set('yes')}>{children}</LeftContext>
        </main>
      </Left>
    );
  }
  const OnLeft = defineScope<() => void>(() => {});
  function LeftContext(props: { onLeft(): void; children?: unknown }) {
    return <OnLeft value={props.onLeft}>{props.children}</OnLeft>;
  }
  function First() {
    const onLeft = readScope(OnLeft);
    const blurred = state(0);
    departedRenders++;
    return (
      <input
        data-blurred={String(blurred())}
        ref={focus}
        onBlur={() => {
          blurred.set(blurred() + 1);
          onLeft();
        }}
      />
    );
  }
  function Second() {
    const value = readScope(Left);
    return <b data-out="true">{value()}</b>;
  }
  const registry = createRouteRegistry(() => {
    group({ layout: Shell }, () => {
      route('/', First);
      route('/second', Second);
    });
  });
  await createSPA({ root, registry });
  flush();
  const renders = departedRenders;

  navigate('/second');
  await settle();
  const left = blursOnRemoval() ? 'yes' : 'no';
  expect(text()).toBe(`${left} 0`);
  expect(departedRenders).toBe(renders);
  bump();
  flush();
  expect(text()).toBe(`${left} 1`);
});

test('a blur write while the app is torn down renders nothing removed', async () => {
  let renders = 0;
  let blurs = 0;
  function App() {
    const blurred = state(false);
    renders++;
    return (
      <input
        data-blurred={String(blurred())}
        ref={focus}
        onBlur={() => {
          blurs++;
          blurred.set(true);
        }}
      />
    );
  }
  await mount(App);
  cleanupApp(root);
  flush();
  expect(blurs).toBe(blursOnRemoval());
  expect(renders).toBe(1);
});

test('a blur write while a focused field is removed keeps the rest correct', async () => {
  let toggle!: () => void;
  let bump!: () => void;
  function App() {
    const open = state(true);
    const blurs = state(0);
    const count = state(0);
    toggle = () => open.set(!open());
    bump = () => count.set(count() + 1);
    return (
      <div>
        {open() ? (
          <input ref={focus} onBlur={() => blurs.set(blurs() + 1)} />
        ) : null}
        <p data-out="true">{`${blurs()} ${count()}`}</p>
      </div>
    );
  }
  await mount(App);
  toggle();
  flush();
  expect(root.querySelector('input')).toBeNull();
  const blurs = blursOnRemoval();
  expect(text()).toBe(`${blurs} 0`);
  bump();
  flush();
  expect(text()).toBe(`${blurs} 1`);
});
