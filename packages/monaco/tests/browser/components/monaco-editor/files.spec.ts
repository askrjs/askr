import { expect, test } from '@playwright/test';
import { openHarness } from '../../open-harness';

test('switching paths keeps each file, its history and its view', async ({
  page,
}) => {
  await openHarness(page);
  const result = await page.evaluate(() => window.askrMonaco.switchFiles());

  expect(result.secondValue).toBe(result.expectedSecond);
  expect(result.sameModel).toBe(true);
  expect(result.value).toBe(result.edited);
  expect(result.selection).toBe(result.expectedSelection);
  expect(result.scrollTop).toBe(500);
  expect(result.reportedBySwitching).toBe(0);
  expect(result.undone).toBe(result.expectedUndone);
  expect(result.disposed).toEqual([true, true]);
});

for (const readOnly of [false, true]) {
  test(`a controlled value across paths keeps unsaved text (readOnly: ${readOnly})`, async ({
    page,
  }) => {
    await openHarness(page);
    const result = await page.evaluate(
      (option) => window.askrMonaco.controlledPaths(option),
      readOnly
    );

    expect(result.opened).toEqual({ value: 'BBB', undone: [] });
    expect(result.typedFirst).toEqual({
      value: 'CCC',
      undone: ['early BBB'],
    });
    expect(result.returned).toBe('unsaved BBB');
    expect(result.reloaded.value).toBe('BBB');
    expect(result.reloaded.undone[0]).toBe('unsaved BBB');
  });
}
