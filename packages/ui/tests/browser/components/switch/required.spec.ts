import { expect, test } from '../../fixtures';

test.describe('Switch - required', () => {
  for (const host of ['native', 'span']) {
    for (const press of ['click', 'keyboard']) {
      test(`should give focus to the ${host} switch after a ${press} submit while off`, async ({
        render,
        run,
        page,
      }) => {
        await render('requiredSwitch', { host });
        const control = page.getByRole('switch', { name: 'Accept' });
        const send = page.getByRole('button', { name: 'Send' });

        if (press === 'click') await send.click();
        else await send.press('Enter');

        await expect(control).toBeFocused();
        expect(await run('focusRing')).toBe(true);
        expect(await run('submits')).toBe(0);
        // The browser still has a message, on a control it can point at.
        const input = await run<{ rendered: boolean; message: string }>(
          'input'
        );
        expect(input.rendered).toBe(true);
        expect(input.message).not.toBe('');

        await page.keyboard.press('Space');
        await expect(control).toHaveAttribute('aria-checked', 'true');
        await send.click();
        await expect.poll(() => run('submits')).toBe(1);
      });
    }
  }

  test('should show no second control in server markup', async ({
    render,
    run,
  }) => {
    await render('serverRendered');
    expect(await run('input')).toMatchObject({ rendered: false });

    // Fails on a markup mismatch, and on the console error that reports one.
    await run('hydrate');

    await expect
      .poll(() => run('input'))
      .toMatchObject({ rendered: true, opacity: '0' });
    await run('dispose');
  });
});
