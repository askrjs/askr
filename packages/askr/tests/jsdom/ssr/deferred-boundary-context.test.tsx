import { describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { createRouteRegistry, route } from '../../../src/router/route';
import { defer, Resolve } from '../../../src/router/deferred';
import { renderRouteRequest } from '../../../src/ssr';
import { registerSSRStyle } from '../../../src/common/render-context';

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

  it.each([
    [
      'with a pending row',
      <tr>
        <td>wait</td>
      </tr>,
    ],
    ['without pending content', null],
  ])(
    'should keep rows written directly in a table in its body %s',
    async (_label, pending) => {
      const value = later('late');
      const { document } = await stream(
        () => (
          <table>
            <Resolve value={value.data} pending={pending}>
              {(text) => (
                <tr>
                  <td>{text}</td>
                </tr>
              )}
            </Resolve>
            <tr>
              <td>static</td>
            </tr>
          </table>
        ),
        value.release
      );

      expect(
        Array.from(
          document.querySelectorAll('table > tbody > tr'),
          (row) => row.textContent
        )
      ).toEqual(['late', 'static']);
      expect(document.querySelectorAll('table > tr')).toHaveLength(0);
    }
  );

  it('should apply two responses on one page and leave no global behind', async () => {
    const render = async (text: string) => {
      const first = later(`${text} one`);
      const second = later(`${text} two`);
      const { html } = await stream(
        () => (
          <ul>
            <Resolve value={first.data}>{(item) => <li>{item}</li>}</Resolve>
            <Resolve value={second.data}>{(item) => <li>{item}</li>}</Resolve>
          </ul>
        ),
        () => {
          second.release();
          first.release();
        }
      );
      return html;
    };
    const html = (await render('a')) + (await render('b'));
    const { window } = new JSDOM(`<div>${html}</div>`, {
      runScripts: 'dangerously',
    });

    expect(
      Array.from(
        window.document.querySelectorAll('li'),
        (item) => item.textContent
      )
    ).toEqual(['a one', 'a two', 'b one', 'b two']);
    expect(
      Object.keys(window).filter((key) => key.startsWith('askr:'))
    ).toEqual([]);
    expect(window.document.querySelectorAll('script, template')).toHaveLength(
      0
    );
  });

  it('should gather the styles of every patch into one registry', async () => {
    const first = later('one');
    const second = later('two');
    function Styled(props: { name: string }) {
      registerSSRStyle(props.name, `.${props.name}{color:red}`);
      return <b class={props.name}>{props.name}</b>;
    }
    const { document } = await stream(
      () => (
        <div>
          <Resolve value={first.data}>
            {(name) => <Styled name={name} />}
          </Resolve>
          <Resolve value={second.data}>
            {(name) => <Styled name={name} />}
          </Resolve>
        </div>
      ),
      () => {
        first.release();
        second.release();
      }
    );

    const styles = document.querySelectorAll('style');
    expect(styles).toHaveLength(1);
    expect(styles[0]!.textContent).toContain('.one{color:red}');
    expect(styles[0]!.textContent).toContain('.two{color:red}');
    expect(styles[0]!.hasAttribute('data-askr-deferred-style')).toBe(false);
  });
});
