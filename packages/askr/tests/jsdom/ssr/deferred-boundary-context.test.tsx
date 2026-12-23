import { describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { createRouteRegistry, route } from '../../../src/router/route';
import { defer, Resolve } from '../../../src/router/deferred';
import { renderRouteRequest } from '../../../src/ssr';

/** Stream `page` and run its patch scripts the way a browser would. */
async function stream(page: () => unknown, release: () => void) {
  const registry = createRouteRegistry(() => {
    route('/', page as never);
  });
  const result = await renderRouteRequest({ url: '/', registry });
  if (result.kind !== 'render' || !result.stream)
    throw new Error('expected stream');
  release();
  const html = await new Response(result.stream).text();
  const { document } = new JSDOM(`<div id="root">${html}</div>`, {
    runScripts: 'dangerously',
  }).window;
  return { html, document };
}

function later<T>(value: T) {
  let release!: () => void;
  const data = defer(
    new Promise<T>((resolve) => {
      release = () => resolve(value);
    })
  );
  return { data, release: () => release() };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('deferred boundary context', () => {
  it('should select the option the select value names after the patch', async () => {
    const options = later(['a', 'b']);
    const { document } = await stream(
      () => (
        <select value="b">
          <Resolve value={options.data} pending={<option value="b">b</option>}>
            {(values) => values.map((value) => <option>{value}</option>)}
          </Resolve>
        </select>
      ),
      options.release
    );

    expect(document.querySelector('option[selected]')?.textContent).toBe('b');
    expect(document.querySelector('select')!.value).toBe('b');
  });

  it('should leave text-only elements free of markers', async () => {
    const value = later('done');
    const { html, document } = await stream(
      () => (
        <textarea>
          <Resolve value={value.data} pending="wait">
            {(text) => text}
          </Resolve>
        </textarea>
      ),
      value.release
    );

    expect(html).toContain('<textarea>wait</textarea>');
    expect(document.querySelector('textarea')!.value).toBe('wait');
    expect(document.querySelector('template')).toBeNull();
  });

  it('should keep MathML annotation content in the MathML namespace', async () => {
    const value = later('n');
    const { document } = await stream(
      () => (
        <math>
          <annotation-xml>
            <Resolve value={value.data}>{(name) => <mi>{name}</mi>}</Resolve>
          </annotation-xml>
        </math>
      ),
      value.release
    );

    const patched = document.querySelector('annotation-xml > mi')!;
    expect(patched.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML');
    expect(document.querySelector('template')).toBeNull();
  });

  it('should keep hostile raw text inside an SVG patch as text', async () => {
    const value = later('</svg></template><img src=x>');
    const { document } = await stream(
      () => (
        <svg>
          <Resolve value={value.data}>
            {(text) => [<style>{text}</style>, <script>{text}</script>]}
          </Resolve>
        </svg>
      ),
      value.release
    );
    await tick();

    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('svg > style')!.textContent).toBe(
      '</svg></template><img src=x>'
    );
  });
});
