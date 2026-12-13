import { expect, test } from 'vite-plus/test';
import { state, type State } from '@askrjs/askr';
import { render } from '@askrjs/askr/testing';

test('should submit range values independently of constraint order on mount and update', () => {
  let amount!: State<number>;
  const app = render(() => {
    amount = state(150);
    const limit = amount() + 50;
    return (
      <form>
        <input name="first" type="range" value={amount()} max={limit} />
        <input name="last" type="range" max={limit} value={amount()} />
        <input name="bound" type="range" value={amount} max={limit} />
      </form>
    );
  });
  try {
    const form = app.container.querySelector('form')!;
    const values = () => Array.from(new FormData(form).values());
    expect(values()).toEqual(['150', '150', '150']);
    amount.set(350);
    app.flush();
    expect(values()).toEqual(['350', '350', '350']);
  } finally {
    app.cleanup();
  }
});

test('should restore a bound range value when its upper limit increases', () => {
  let limit!: State<number>;
  const app = render(() => {
    limit = state(100);
    return <input type="range" value={150} max={limit} />;
  });
  try {
    const input = app.container.querySelector('input')!;
    expect(input.value).toBe('100');
    limit.set(200);
    app.flush();
    expect(input.value).toBe('150');
  } finally {
    app.cleanup();
  }
});

test('should restore the live range value when a later DOM write fails', () => {
  let changed!: State<boolean>;
  const app = render(() => {
    changed = state(false);
    return (
      <form>
        <input
          type="range"
          value={changed() ? 50 : 150}
          max={changed() ? 90 : 200}
        />
        <span title={changed() ? 'reject' : 'ready'} />
      </form>
    );
  });
  try {
    const input = app.container.querySelector('input')!;
    const span = app.container.querySelector('span')!;
    const set = span.setAttribute.bind(span);
    span.setAttribute = (key, value) => {
      if (value === 'reject') throw new Error('write failed');
      set(key, value);
    };
    changed.set(true);
    expect(() => app.flush()).toThrow('write failed');
    expect([input.max, input.value]).toEqual(['200', '150']);
  } finally {
    app.cleanup();
  }
});

test('should reconcile stable input bindings after an edit and an unrelated render', () => {
  let revision!: State<number>;
  const app = render(() => {
    revision = state(0);
    const value = state('saved');
    const checked = state(false);
    return (
      <form data-revision={revision()}>
        <input value={value} />
        <input value={() => value()} />
        <input type="checkbox" checked={checked} />
      </form>
    );
  });
  try {
    const [stable, inline, box] = app.container.querySelectorAll('input');
    stable!.value = inline!.value = 'edited';
    box!.click();
    expect(box!.checked).toBe(true);
    revision.set(1);
    app.flush();
    expect([stable!.value, inline!.value, box!.checked]).toEqual([
      'saved',
      'saved',
      false,
    ]);
  } finally {
    app.cleanup();
  }
});
