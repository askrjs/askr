import { expect, test } from 'vite-plus/test';
import { getSignal, state } from '@askrjs/askr';
import { cleanupApp } from '@askrjs/askr/boot';
import { createIsland, hasApp } from '@askrjs/askr/client';
import type { ComponentContext } from '../../../src/common/component';

test('should mount fresh content and share cleanup with the boot entry', () => {
  const root = document.createElement('div');
  const original = document.createElement('button');
  root.append(original);
  const contexts: ComponentContext[] = [];
  createIsland({
    root,
    component: (_, context) => {
      contexts.push(context!);
      const count = state(0);
      return <button onClick={() => count.set(count() + 1)}>{count()}</button>;
    },
  });
  const button = root.querySelector('button')!;
  expect(button).not.toBe(original);
  expect(hasApp(root)).toBe(true);
  button.click();
  expect(button.textContent).toBe('1');
  cleanupApp(root);
  expect(hasApp(root)).toBe(false);
  expect(root.childNodes).toHaveLength(0);
  expect(contexts[0].signal.aborted).toBe(true);
  expect(contexts[0].signal).toBe(contexts[1].signal);
  expect(contexts[0].signal.reason.name).toBe('AbortError');
});

test('should abort a component signal already read through getSignal', () => {
  const root = document.createElement('div');
  let signal!: AbortSignal;
  createIsland({
    root,
    component: (_, context) => {
      signal = getSignal();
      expect(context!.signal).toBe(signal);
      return <p />;
    },
  });
  expect(signal.aborted).toBe(false);
  cleanupApp(root);
  expect(signal.aborted).toBe(true);
});
