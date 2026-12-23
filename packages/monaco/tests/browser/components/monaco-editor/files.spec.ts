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
