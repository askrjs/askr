import { afterEach, expect, it, vi } from 'vite-plus/test';
import {
  removeDynamicStyleRule,
  setDynamicStyleRule,
} from '../../../src/components/_internal/dynamic-style';

afterEach(() => {
  vi.restoreAllMocks();
  document
    .querySelectorAll('style[data-askr-dynamic-styles]')
    .forEach((node) => node.remove());
});

it('should preserve unrelated live CSS rules through insertion, update and removal', () => {
  const put = (key: string, width: number) =>
    setDynamicStyleRule(key, '.' + key, { width: width + 'px' });
  put('first', 10);
  put('second', 20);
  put('third', 30);
  const style = document.querySelector<HTMLStyleElement>(
    'style[data-askr-dynamic-styles]'
  )!;
  const retained = style.sheet!.cssRules[1];
  put('first', 11);
  put('fourth', 40);
  removeDynamicStyleRule('first');
  put('third', 31);
  expect(style.sheet!.cssRules[0]).toBe(retained);
  expect(
    Array.from(
      style.sheet!.cssRules,
      (rule) => (rule as CSSStyleRule).style.width
    )
  ).toEqual(['20px', '31px', '40px']);
});

it('should bound selector probes when adding rules to a fully occupied registry', () => {
  const host = document.body.appendChild(document.createElement('div'));
  try {
    const read = vi.spyOn(document, 'querySelector');
    for (let i = 0; i < 544; i++) {
      const id = 'active-' + i;
      host.appendChild(document.createElement('div')).id = id;
      setDynamicStyleRule(id, '#' + id, { height: '2px' });
    }
    expect(read.mock.calls.length).toBeLessThanOrEqual(544);
    const sheet = document.querySelector<HTMLStyleElement>(
      'style[data-askr-dynamic-styles]'
    )!.sheet!;
    expect(sheet.cssRules).toHaveLength(544);
  } finally {
    host.remove();
  }
});

it('should revisit previously mounted rules as new rules keep arriving', () => {
  const host = document.body.appendChild(document.createElement('div'));
  try {
    const mount = (i: number) => {
      const id = 'progress-' + i;
      host.appendChild(document.createElement('div')).id = id;
      setDynamicStyleRule(id, '[id="' + id + '"]', { height: '1px' });
    };
    for (let i = 0; i < 513; i++) mount(i);
    host.firstElementChild!.remove();
    for (let i = 513; i < 1100; i++) mount(i);
    const sheet = document.querySelector<HTMLStyleElement>(
      'style[data-askr-dynamic-styles]'
    )!.sheet!;
    expect(sheet.cssRules).toHaveLength(1099);
    expect((sheet.cssRules[0] as CSSStyleRule).selectorText).toBe(
      '[id="progress-1"]'
    );
  } finally {
    host.remove();
  }
});

it('should recover all rules when reattaching the style element replaces its stylesheet', () => {
  setDynamicStyleRule('a', '.a', { width: '1px' });
  setDynamicStyleRule('b', '.b', { width: '2px' });
  const style = document.querySelector<HTMLStyleElement>(
    'style[data-askr-dynamic-styles]'
  )!;
  style.remove();
  document.head.appendChild(style);
  setDynamicStyleRule('b', '.b', { width: '3px' });
  expect(
    Array.from(
      style.sheet!.cssRules,
      (rule) => (rule as CSSStyleRule).style.width
    )
  ).toEqual(['1px', '3px']);
  style.remove();
  document.head.appendChild(style);
  removeDynamicStyleRule('a');
  expect(style.sheet!.cssRules).toHaveLength(1);
  expect((style.sheet!.cssRules[0] as CSSStyleRule).style.width).toBe('3px');
});
