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
  // One switch for assistive technology, not two.
  await expect(page.getByRole('switch')).toHaveCount(1);
  await expect(host(page)).not.toHaveCSS('outline-style', 'none');
}

async function expectAtRest(page: Page) {
  await expect(submission(page)).toHaveAttribute('aria-hidden', 'true');
  await expect(host(page)).not.toHaveAttribute('aria-hidden');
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

  test('should keep standing in through a render', async ({
    render,
    run,
    page,
  }) => {
    await render('changingSwitch');
    await send(page).click();
    await expectStandIn(page);

    await run('change', { title: 'second' });

    await expect(host(page)).toHaveAttribute('title', 'second');
    await expectStandIn(page);
  });

  const changes = {
    disabled: [{ disabled: true }, { disabled: false }],
    'not required': [{ required: false }, { required: true }],
    'without a name': [{ name: undefined }, { name: 'terms' }],
  };
  for (const [label, [away, back]] of Object.entries(changes)) {
    test(`should not stay hidden after becoming ${label}`, async ({
      render,
      run,
      page,
    }) => {
      await render('changingSwitch');
      await send(page).click();
      await expectStandIn(page);

      for (const next of [away, back]) {
        await run('change', next);
        await expect(host(page)).not.toHaveAttribute('aria-hidden');
        await expect(host(page)).not.toHaveAttribute('data-focus-visible');
      }
    });
  }

  for (const [label, away, back] of [
    [
      'its fieldset is disabled',
      (node: HTMLFieldSetElement) => void (node.disabled = true),
      (node: HTMLFieldSetElement) => void (node.disabled = false),
    ],
    [
      'it was hidden from view',
      (node: HTMLFieldSetElement) => void (node.style.display = 'none'),
      (node: HTMLFieldSetElement) => void (node.style.display = ''),
    ],
  ] as const) {
    test(`should not stay hidden once ${label}`, async ({ render, page }) => {
      await render('changingSwitch');
      await send(page).click();
      await expectStandIn(page);

      await page.locator('fieldset').evaluate(away);
      await page.locator('fieldset').evaluate(back);
      await send(page).focus();

      await expectAtRest(page);
    });
  }

  for (const way of ['focused', 'pressed']) {
    test(`should not stay hidden when ${way} after its form is moved`, async ({
      render,
      page,
    }) => {
      await render('requiredSwitch', {});
      await send(page).click();
      await expectStandIn(page);

      // Firefox and WebKit drop the focus here without a `blur`.
      await page.locator('form').evaluate((form) => {
        form.parentElement!.append(form);
      });
      if (way === 'focused') await host(page).focus();
      else await host(page).click();

      await expectAtRest(page);
      await expect(host(page)).not.toHaveAttribute('data-focus-visible');
    });
  }

  test('should not stay hidden while nothing focuses it after its form is moved', async ({
    render,
    page,
  }) => {
    await render('requiredSwitch', {});
    await send(page).click();
    await expectStandIn(page);

    await page.locator('form').evaluate((form) => {
      form.parentElement!.append(form);
    });

    await expectAtRest(page);
    await expect(host(page)).not.toHaveAttribute('data-focus-visible');
  });

  test('should leave no ring after a click on the label of a span switch', async ({
    render,
    page,
  }) => {
    await render('requiredSwitch', { host: 'span' });

    // Room beside the switch: a press on the label, not on the switch in it.
    await page.locator('label').evaluate((label) => {
      label.style.paddingLeft = '40px';
    });
    await page.locator('label').click({ position: { x: 3, y: 3 } });

    await expect(host(page)).toHaveAttribute('aria-checked', 'true');
    await expect(submission(page)).not.toBeFocused();
    await expectAtRest(page);
    await expect(host(page)).not.toHaveAttribute('data-focus-visible');
  });

  test("should give way to a page's own ring in a layer", async ({
    render,
    page,
  }) => {
    await render('requiredSwitch', {});
    await page.addStyleTag({
      content:
        '@layer app { [data-slot="switch"][data-focus-visible] { outline: 4px dashed red; } }',
    });

    await send(page).click();

    await expectStandIn(page);
    await expect(host(page)).toHaveCSS('outline-style', 'dashed');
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
