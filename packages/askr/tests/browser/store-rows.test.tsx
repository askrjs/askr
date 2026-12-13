import { expect, test } from 'vite-plus/test';
import { state, store, unwrap } from '@askrjs/askr';
import { For } from '@askrjs/askr/control';
import { render } from '@askrjs/askr/testing';

test('should keep keyed rows in sync with edits and replacements in a store', () => {
  let people!: { id: number; name: string }[];
  const app = render(() => {
    people = store([{ id: 1, name: 'Ada' }]);
    return (
      <For each={people} by={(person) => person.id}>
        {(person) => <p>{person.name}</p>}
      </For>
    );
  });
  try {
    const row = app.container.querySelector('p')!;
    people[0]!.name = 'Grace';
    app.flush();
    expect(row.textContent).toBe('Grace');
    const previous = people[0]!;
    people[0] = { id: 1, name: 'Kim' };
    app.flush();
    expect(row.textContent).toBe('Kim');
    previous.name = 'Old';
    people[0]!.name = 'Lee';
    app.flush();
    expect(app.container.querySelector('p')).toBe(row);
    expect(row.textContent).toBe('Lee');
  } finally {
    app.cleanup();
  }
});

test('should preserve selection and raw lookups after filtering a store array', () => {
  const first = { id: 1 };
  let model!: { rows: { id: number }[] };
  const app = render(() => {
    model = store({ rows: [first, { id: 2 }] });
    const selected = state(model.rows[0]);
    return <p>{model.rows[0] === selected() ? 'selected' : 'lost'}</p>;
  });
  try {
    const selected = model.rows[0]!;
    model.rows = model.rows.filter((row) => row.id !== 2);
    app.flush();
    expect(app.container.textContent).toBe('selected');
    expect(unwrap(model.rows[0])).toBe(first);
    expect(model.rows.includes(first)).toBe(true);
    expect(model.rows.indexOf(selected)).toBe(0);
    expect(model.rows.lastIndexOf(first)).toBe(0);
    expect(model.rows.indexOf(first, 1)).toBe(-1);
    model.rows = [selected, first, selected];
    expect(model.rows.indexOf(first)).toBe(0);
    expect(model.rows.lastIndexOf(selected)).toBe(2);
    expect(model.rows.lastIndexOf(first, -2)).toBe(1);
  } finally {
    app.cleanup();
  }
});
