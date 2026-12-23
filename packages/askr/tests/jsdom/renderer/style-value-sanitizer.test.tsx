import { describe, it, expect, afterEach } from 'vite-plus/test';
import { renderToStringSync } from '../../../src/ssr';
import { createIsland } from '../../../test-utils/render/create-island';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

/**
 * Style objects reject values that load resources or run code, and nothing
 * else. Layout, transform, filter and shape functions are ordinary CSS and
 * must survive on the client and in SSR.
 */
describe('style object value sanitizer', () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  const ordinary = {
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    transform: 'translate3d(1px, 2px, 3px) rotate3d(1, 0, 0, 45deg)',
    filter: 'blur(4px) drop-shadow(0 0 2px red)',
    backdropFilter: 'blur(2px)',
    clipPath: 'polygon(0 0, 100% 0, 100% 100%)',
    paddingTop: 'env(safe-area-inset-top)',
    content: '"\\201C"',
  };

  const unsafe = {
    width: 'expression(alert(1))',
    backgroundImage: 'url(https://attacker.test/tracker.png)',
    maskImage: 'image-set("https://attacker.test/a.png" 1x)',
    // CSS escapes must not smuggle a blocked function past the check.
    borderImage: '\\75 rl(https://attacker.test/b.png)',
    listStyleImage: 'u\\000072l(/c.png)',
    // Characters removed from the written value must not rebuild a name.
    outline: 'ur{}l(//attacker.test/d.png)',
    cursor: 'u<>rl(//attacker.test/e.png)',
    borderImageSource: 'image-s{}et("//attacker.test/f.png" 1x)',
    // CSS folds CRLF into one newline, which the hex escape consumes.
    maskBorderSource: '\\75\r\nrl(//attacker.test/g.png)',
  };

  it('should keep ordinary CSS functions in client style objects', () => {
    const mounted = createTestContainer();
    cleanup = mounted.cleanup;
    createIsland({
      root: mounted.container,
      component: () => <div style={{ ...ordinary, ...unsafe }}>x</div>,
    });
    flushScheduler();
    const style = mounted.container.querySelector('div')!.style;
    const reference = document.createElement('div').style;
    Object.assign(reference, ordinary);
    for (const name of [
      'grid-template-columns',
      'transform',
      'filter',
      'backdrop-filter',
      'clip-path',
      'content',
    ]) {
      const expected = reference.getPropertyValue(name);
      expect(expected).not.toBe('');
      expect(style.getPropertyValue(name)).toBe(expected);
    }
    expect(style.getPropertyValue('width')).toBe('');
    expect(style.getPropertyValue('background-image')).toBe('');
    expect(style.getPropertyValue('mask-image')).toBe('');
    expect(style.getPropertyValue('border-image')).toBe('');
    expect(style.getPropertyValue('list-style-image')).toBe('');
    const attribute =
      mounted.container.querySelector('div')!.getAttribute('style') ?? '';
    expect(attribute).not.toContain('attacker.test');
    expect(attribute).not.toContain('expression');
    expect(attribute).not.toContain('c.png');
    for (const name of ['d.png', 'e.png', 'f.png', 'g.png']) {
      expect(attribute).not.toContain(name);
    }
  });

  it('should keep ordinary CSS functions in SSR style objects', () => {
    const html = renderToStringSync(() => (
      <div style={{ ...ordinary, ...unsafe }}>x</div>
    ));
    expect(html).toContain('grid-template-columns:repeat(3, minmax(0, 1fr))');
    expect(html).toContain(
      'transform:translate3d(1px, 2px, 3px) rotate3d(1, 0, 0, 45deg)'
    );
    expect(html).toContain('filter:blur(4px) drop-shadow(0 0 2px red)');
    expect(html).toContain('backdrop-filter:blur(2px)');
    expect(html).toContain('clip-path:polygon(0 0, 100% 0, 100% 100%)');
    expect(html).toContain('padding-top:env(safe-area-inset-top)');
    expect(html).toContain('content:&quot;\\201C&quot;');
    expect(html).not.toContain('expression');
    expect(html).not.toContain('attacker.test');
    expect(html).not.toContain('c.png');
    for (const name of ['d.png', 'e.png', 'f.png', 'g.png']) {
      expect(html).not.toContain(name);
    }
    expect(html).not.toContain('width:');
  });

  const separators = [
    'red;position:fixed',
    'red\\\\;x;position:fixed',
    '"a";position:fixed',
    'calc(1px);position:fixed',
    'red /* ; */;position:fixed',
    'red)/*;position:fixed',
    // Unfinished constructs would swallow the declarations that follow.
    '"unfinished',
    "'unfinished",
    'calc(1px',
    '[unfinished',
    'red /* unfinished',
    'trailing\\',
    '"line\nbreak"',
    'red)',
    ']',
  ];

  it.each(separators)(
    'should omit a value that is not one CSS value: %j',
    (value) => {
      const style = { color: value, '--note': value, opacity: 0.5 };
      expect(renderToStringSync(() => <div style={style}>x</div>)).toBe(
        '<div style="opacity:0.5;">x</div>'
      );

      const mounted = createTestContainer();
      cleanup = mounted.cleanup;
      createIsland({
        root: mounted.container,
        component: () => <div style={style}>x</div>,
      });
      flushScheduler();
      const rendered = mounted.container.querySelector('div')!.style;
      expect(Array.from(rendered)).toEqual(['opacity']);
    }
  );

  it('should keep quoted, bracketed, commented and escaped semicolons', () => {
    const values = {
      content: '"a;b \\" ;" \';\'',
      '--data': '"data:image/png;base64,AAAA"',
      '--list': '[a;b] fn(c;d)',
      '--comment': 'a /* ; " ( */ b',
      '--escaped': 'a\\;b',
      fontFamily: '"Semi;Colon", serif',
    };
    const html = renderToStringSync(() => <div style={values}>x</div>);
    const parsed = document.createElement('template');
    parsed.innerHTML = html;
    const style = (parsed.content.firstChild as HTMLElement).getAttribute(
      'style'
    );
    expect(style).toBe(
      Object.entries(values)
        .map(
          ([name, value]) =>
            `${name === 'fontFamily' ? 'font-family' : name}:${value};`
        )
        .join('')
    );
  });

  it('should not let a property name add declarations', () => {
    const style = {
      'color:red;position': 'fixed',
      'color;position': 'fixed',
      'a"b': 'c',
      '--': 'x',
      opacity: 0.5,
    };
    expect(renderToStringSync(() => <div style={style}>x</div>)).toBe(
      '<div style="opacity:0.5;">x</div>'
    );
  });

  it('should write custom property names that need escaping as one name', () => {
    const style = { '--spacing-0.5': '2px', '--a;position:fixed': 'y' };
    expect(renderToStringSync(() => <div style={style}>x</div>)).toBe(
      '<div style="--spacing-0\\.5:2px;--a\\;position\\:fixed:y;">x</div>'
    );
    const mounted = createTestContainer();
    cleanup = mounted.cleanup;
    createIsland({
      root: mounted.container,
      component: () => <div style={style}>x</div>,
    });
    flushScheduler();
    const rendered = mounted.container.querySelector('div')!.style;
    expect(rendered.getPropertyValue('--spacing-0.5')).toBe('2px');
    expect(rendered.getPropertyValue('position')).toBe('');
  });

  it('should ignore inherited style declarations in SSR like the DOM renderer', () => {
    const style = Object.assign(Object.create({ color: 'red' }), {
      opacity: 0.5,
    });
    const html = renderToStringSync(() => <div style={style}>x</div>);
    expect(html).toContain('style="opacity:0.5;"');
    expect(html).not.toContain('color:red');
  });
});
