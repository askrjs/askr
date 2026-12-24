/**
 * A `<template>`'s content is not part of the document. A streamed page still
 * has to end with the content the settled page has there.
 */
import { describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { createRouteRegistry, route } from '../../../src/router/route';
import { defer, Resolve } from '../../../src/router/deferred';
import { renderRouteRequest, renderToString } from '../../../src/ssr';
import { applyDeferredStreamPatches } from '../../../src/boot/hydration';

type Slot = (content: () => unknown, pending?: unknown) => unknown;

const row = (text: string) => (
  <tr>
    <td>{text}</td>
  </tr>
);

const SHAPES: Record<string, (slot: Slot) => unknown> = {
  alone: (slot) => (
    <template>
      {slot(
        () => (
          <p>a</p>
        ),
        <p>wait</p>
      )}
    </template>
  ),
  'inside an element': (slot) => (
    <template>
      <div>
        {slot(
          () => (
            <p>a</p>
          ),
          <p>wait</p>
        )}
      </div>
    </template>
  ),
  'in a template in a template': (slot) => (
    <template>
      <template>
        {slot(() => (
          <p>a</p>
        ))}
      </template>
    </template>
  ),
  'around a template with a boundary': (slot) => (
    <main>
      {slot(() => (
        <template>
          {slot(() => (
            <p>a</p>
          ))}
        </template>
      ))}
    </main>
  ),
  'rows in a table': (slot) => (
    <template>
      <table>
        {slot(() => row('a'), row('wait'))}
        {row('b')}
      </table>
    </template>
  ),
  'beside a template in SVG': (slot) => (
    <main>
      <svg>
        <template />
      </svg>
      {slot(() => (
        <p>a</p>
      ))}
    </main>
  ),
  'bare rows': (slot) => (
    <template>{slot(() => row('a'), row('wait'))}</template>
  ),
};

async function streamed(shape: (slot: Slot) => unknown) {
  const releases: (() => void)[] = [];
  const values: ReturnType<typeof defer<string>>[] = [];
  const registry = createRouteRegistry(() => {
    route('/', () => {
      let index = 0;
      const slot: Slot = (content, pending) => {
        const at = index++;
        values[at] ??= defer(
          new Promise<string>((resolve) => {
            releases.push(() => resolve(''));
          })
        );
        return (
          <Resolve value={values[at]!} pending={pending as never}>
            {() => content() as never}
          </Resolve>
        );
      };
      return shape(slot) as never;
    });
  });
  const result = await renderRouteRequest({ url: '/', registry });
  if (result.kind !== 'render' || !result.stream)
    throw new Error('expected stream');
  // A nested boundary is only asked for once its parent has settled.
  const text = new Response(result.stream).text();
  let done = false;
  void text.then(() => (done = true));
  while (!done) {
    for (const release of releases.splice(0)) release();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return text;
}

/** The page's own markup, without what only the transport needs. */
function markup(root: Element): string {
  const clean = (node: DocumentFragment | Element) => {
    for (const script of node.querySelectorAll('script')) script.remove();
    const walker = node.ownerDocument!.createTreeWalker(node, 128);
    const comments: Node[] = [];
    while (walker.nextNode()) comments.push(walker.currentNode);
    for (const comment of comments) comment.parentNode?.removeChild(comment);
    for (const template of node.querySelectorAll('template')) {
      if (template.content) clean(template.content);
    }
  };
  const copy = root.ownerDocument.importNode(root, true);
  clean(copy);
  return copy.innerHTML;
}

describe('a boundary inside a template', () => {
  it.each(Object.keys(SHAPES))(
    'gets its streamed content: %s',
    async (name) => {
      const shape = SHAPES[name]!;
      const settled = new JSDOM(
        `<div id="root">${renderToString(
          () => shape((content) => content()) as never
        )}</div>`
      ).window.document.querySelector('#root')!;
      const html = await streamed(shape);

      const scripted = new JSDOM(`<div id="root">${html}</div>`, {
        runScripts: 'dangerously',
      }).window.document.querySelector('#root')!;
      const blocked = document.createElement('div');
      blocked.innerHTML = html;
      applyDeferredStreamPatches(blocked);

      expect(markup(scripted)).toBe(markup(settled));
      expect(markup(blocked)).toBe(markup(settled));
    }
  );
});
