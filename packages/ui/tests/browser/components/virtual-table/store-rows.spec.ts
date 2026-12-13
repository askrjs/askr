import { expect, test } from '../../fixtures';

test('should keep both virtual counts and selection in sync with an appended store row', async ({
  render,
  root,
  run,
}) => {
  await render();
  await run('append');
  const rows = root.locator('[data-slot="virtual-list-row"]');
  await expect(rows).toHaveText(['A', 'B', 'C']);
  expect(await run('counts')).toEqual([3, 3]);
  await expect(rows.last()).toHaveAttribute('aria-setsize', '3');
  await expect(root.getByRole('grid')).toHaveAttribute('aria-rowcount', '4');
  expect(await run('select', 'C')).toBe(2);
  await expect(root.locator('[data-row-key="C"]')).toHaveAttribute(
    'aria-selected',
    'true'
  );
});

test('should resolve the current key after a store reorder or an in-place key edit', async ({
  render,
  root,
  run,
}) => {
  await render();
  await run('reverse');
  expect(await run('select', 'A')).toBe(1);
  await expect(root.locator('[data-row-key="A"]')).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await run('rename');
  expect(await run('select', 'D')).toBe(0);
  await expect(root.locator('[data-row-key="D"]')).toHaveAttribute(
    'aria-selected',
    'true'
  );
});
