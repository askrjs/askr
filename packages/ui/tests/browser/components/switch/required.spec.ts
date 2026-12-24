import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures';

const host = (page: Page) => page.locator('[data-slot="switch"]');
const submission = (page: Page) => page.locator('input[name="terms"]');
const field = (page: Page, name: string) =>
  page.getByRole('textbox', { name, exact: true });
const send = (page: Page) => page.getByRole('button', { name: 'Send' });

/**
 * The browser keeps the focus on the control it reported, so that control
 * answers as the switch and the switch carries the ring.
 */
async function expectStandIn(page: Page) {
  const input = submission(page);
  await expect(input).toBeFocused();
  await expect(input).toHaveRole('switch');
  await expect(input).toHaveAccessibleName('Accept');
  await expect(input).not.toHaveAttribute('aria-hidden');
  await expect(input).not.toBeChecked();
  await expect(host(page)).not.toHaveCSS('outline-style', 'none');
}

async function expectAtRest(page: Page) {
  await expect(submission(page)).toHaveAttribute('aria-hidden', 'true');
  await expect(page.getByRole('switch')).toHaveCount(1);
}

test.describe('Switch - required', () => {
  for (const kind of ['native', 'span']) {
    for (const way of ['click', 'Enter', 'requestSubmit', 'reportValidity']) {
      test(`should report the ${kind} switch on every ${way} while off`, async ({
        render,
        run,
        page,
      }) => {
        await render('requiredSwitch', { host: kind });

        for (let attempt = 0; attempt < 3; attempt++) {
          // Leaving, as a person would between attempts.
          await field(page, 'Before').focus();
          await expectAtRest(page);
          if (way === 'click') await send(page).click();
          else if (way === 'Enter') await send(page).press('Enter');
          else await run(way);
          await expectStandIn(page);
        }
        expect(await run('submits')).toBe(0);
      });
    }

    test(`should turn the ${kind} switch on from the reported control`, async ({
      render,
      run,
      page,
    }) => {
      await render('requiredSwitch', { host: kind });
      await send(page).click();
      await expectStandIn(page);

      // Enter does nothing to a switch, and must not submit the form.
      await page.keyboard.press('Enter');
      await expect(host(page)).toBeFocused();
      await expect(host(page)).toHaveAttribute('aria-checked', 'false');

      await field(page, 'Before').focus();
      await send(page).click();
      await expectStandIn(page);
      await page.keyboard.press('Space');
      await expect(host(page)).toHaveAttribute('aria-checked', 'true');
      await expect(host(page)).toBeFocused();
      await expectAtRest(page);
      expect(await run('submits')).toBe(0);

      await send(page).click();
      await expect.poll(() => run('submits')).toBe(1);
    });

    test(`should leave the reported ${kind} switch with one Tab either way`, async ({
      render,
      page,
    }) => {
      await render('requiredSwitch', { host: kind });

      await send(page).click();
      await expectStandIn(page);
      await page.keyboard.press('Tab');
      await expect(field(page, 'After')).toBeFocused();
      await expectAtRest(page);

      await send(page).click();
      await expectStandIn(page);
      await page.keyboard.press('Shift+Tab');
      await expect(field(page, 'Before')).toBeFocused();
      await expectAtRest(page);
    });
  }

  for (const text of ['before', 'after']) {
    test(`should report a second invalid field ${text} the switch in turn`, async ({
      render,
      run,
      page,
    }) => {
      await render('requiredSwitch', { text });
      await send(page).click();

      if (text === 'before') {
        await expect(field(page, 'Name')).toBeFocused();
        await field(page, 'Name').fill('a');
        await send(page).click();
        await expectStandIn(page);
        await page.keyboard.press('Space');
      } else {
        await expectStandIn(page);
        await page.keyboard.press('Space');
        await send(page).click();
        await expect(field(page, 'Name')).toBeFocused();
        await expectAtRest(page);
        await field(page, 'Name').fill('a');
      }

      await expect(host(page)).toHaveAttribute('aria-checked', 'true');
      await send(page).click();
      await expect.poll(() => run('submits')).toBe(1);
    });
  }

  test('should keep Tab inside a focus trap from the reported switch', async ({
    render,
    page,
  }) => {
    await render('requiredSwitch', { trapped: true });

    await send(page).click();
    await expectStandIn(page);
    await page.keyboard.press('Tab');
    await expect(field(page, 'First')).toBeFocused();

    await send(page).click();
    await expectStandIn(page);
    await page.keyboard.press('Shift+Tab');
    await expect(field(page, 'Last')).toBeFocused();
  });

  test('should say that it is required', async ({ render, page }) => {
    await render('requiredSwitch', {});

    await expect(host(page)).toHaveAttribute('aria-required', 'true');
  });

  test('should work the same after hydrating server markup', async ({
    render,
    run,
    page,
  }) => {
    await render('serverRendered');
    await expect(submission(page)).toBeHidden();
    await expect(host(page)).toHaveAttribute('aria-required', 'true');

    // Fails on a markup mismatch, and on the console error that reports one.
    await run('hydrate');

    for (let attempt = 0; attempt < 2; attempt++) {
      await field(page, 'Before').focus();
      await send(page).click();
      await expectStandIn(page);
    }
    expect(await run('submits')).toBe(0);
    await run('dispose');
  });
});
