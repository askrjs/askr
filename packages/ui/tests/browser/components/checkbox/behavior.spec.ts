import { expect, test } from '../../fixtures';

test.describe('Checkbox - Behavior', () => {
  test('should render a native checkbox input by default', async ({
    render,
    root,
  }) => {
    await render('nativeDefault');
    const input = root.locator('input[type="checkbox"]');

    await expect(input).toHaveCount(1);
    await expect(input).toHaveAttribute('data-slot', 'checkbox');
    await expect(input).toHaveAttribute('data-state', 'unchecked');
    await expect(input).toHaveAttribute('aria-checked', 'false');
  });

  test('should invoke onPress exactly once per native click', async ({
    render,
    root,
    run,
  }) => {
    await render('nativePress');
    await root.locator('input').click();

    expect(await run<number>('pressCount')).toBe(1);
  });

  test('should emit uncontrolled state changes through onCheckedChange', async ({
    render,
    root,
    run,
  }) => {
    await render('uncontrolled');
    const input = root.locator('input');

    await expect(input).not.toBeChecked();

    await input.click();

    expect(await run<boolean[][]>('calls')).toContainEqual([true]);
    await expect(input).toBeChecked();
    await expect(input).toHaveAttribute('data-state', 'checked');
  });

  test('should call onCheckedChange in controlled mode', async ({
    render,
    root,
    run,
  }) => {
    await render('controlled');
    await root.locator('input').click();

    expect(await run<boolean[][]>('calls')).toContainEqual([true]);
  });

  test('should block native interaction when disabled', async ({
    render,
    root,
    run,
  }) => {
    await render('disabledNative');
    const input = root.locator('input');

    await expect(input).toBeDisabled();
    await expect(input).toHaveAttribute('aria-disabled', 'true');

    // A programmatic `.click()`, as the vitest original used: Playwright's
    // `locator.click()` would wait for the input to become enabled instead.
    await input.evaluate((node: HTMLElement) => node.click());

    expect(await run<number>('pressCount')).toBe(0);
  });

  test('should keep component-owned checked ARIA state authoritative', async ({
    render,
    root,
  }) => {
    await render('ariaStateOverrides');

    await expect(
      root.locator('[data-testid="native-checkbox"]')
    ).toHaveAttribute('aria-checked', 'false');
    await expect(
      root.locator('[data-testid="child-checkbox"]')
    ).toHaveAttribute('aria-checked', 'mixed');
  });

  test('should keep native and asChild disabled ARIA state authoritative', async ({
    render,
    root,
  }) => {
    await render('ariaStateOverrides');

    await expect(
      root.locator('[data-testid="child-checkbox"]')
    ).toHaveAttribute('aria-disabled', 'true');
    await expect(
      root.locator('[data-testid="native-checkbox"]')
    ).toBeDisabled();
    await expect(
      root.locator('[data-testid="native-checkbox"]')
    ).toHaveAttribute('aria-disabled', 'true');
  });

  test('should apply checked and indeterminate state hooks to the native host', async ({
    render,
    root,
  }) => {
    await render('checkedIndeterminate');
    const input = root.locator('input');

    await expect(input).toHaveCount(1);
    await expect(input).not.toHaveAttribute('aria-checked');
    await expect(input).toHaveAttribute('data-state', 'indeterminate');
    expect(
      await input.evaluate((node: HTMLInputElement) => node.indeterminate)
    ).toBe(true);
  });

  test('should keep controlled checkboxes mixed when the owner declines a change', async ({
    render,
    root,
    run,
  }) => {
    await render('controlledMixed');
    const inputs = root.locator('input');
    await inputs.first().click();
    await inputs.last().press('Space');
    expect(await run('calls')).toEqual([[true], [false]]);
    expect(
      await inputs.evaluateAll((nodes: HTMLInputElement[]) =>
        nodes.map((node) => [
          node.checked,
          node.indeterminate,
          node.dataset.state,
        ])
      )
    ).toEqual([
      [false, true, 'indeterminate'],
      [true, true, 'indeterminate'],
    ]);
  });

  test('should update native indeterminate state on a retained input', async ({
    render,
    run,
  }) => {
    await render('retainedIndeterminate');

    expect(await run('snapshot')).toEqual({
      sameInput: true,
      refIsInput: true,
      indeterminate: false,
    });

    await run('setIndeterminate', true);
    expect(await run('snapshot')).toEqual({
      sameInput: true,
      refIsInput: true,
      indeterminate: true,
    });

    await run('setIndeterminate', false);
    expect(await run('snapshot')).toEqual({
      sameInput: true,
      refIsInput: true,
      indeterminate: false,
    });
  });

  test('should preserve child and Checkbox refs for a custom asChild host', async ({
    render,
    run,
  }) => {
    await render('asChildRef');

    expect(await run<Record<string, boolean>>('refChecks')).toEqual({
      child: true,
      component: true,
    });
  });

  test('should preserve native input behavior when it is the asChild host', async ({
    render,
    run,
  }) => {
    await render('asChildNativeInput');

    expect(await run('snapshot')).toEqual({
      checked: true,
      disabled: true,
      required: true,
      name: 'outer-terms',
      value: 'accepted',
      role: null,
      ariaChecked: null,
      indeterminate: true,
      formValue: null,
      childRefAttached: true,
      componentRefAttached: true,
    });
  });

  test('should use native Space activation for an asChild checkbox input', async ({
    page,
    render,
    run,
  }) => {
    await render('asChildNativeInputActivation');
    await run('focus');
    await page.keyboard.press('Space');

    expect(await run<boolean>('checked')).toBe(true);
    expect(await run<string>('ariaChecked')).toBe('true');
    expect(await run<boolean[][]>('calls')).toEqual([[true]]);
  });

  test('should reset a native asChild input to the Checkbox default', async ({
    render,
    run,
  }) => {
    await render('asChildNativeInputReset');
    await run('reset');

    expect(await run('snapshot')).toEqual({
      checked: false,
      defaultChecked: false,
      calls: [],
    });
  });

  test('should ignore Enter and toggle native and asChild hosts with Space', async ({
    render,
    root,
    run,
  }) => {
    await render('keyboardActivation');
    const nativeCheckbox = root.locator('[data-testid="native-checkbox"]');
    const checkbox = root.locator('[data-slot="checkbox"]:not(input)');

    await nativeCheckbox.press('Enter');
    await expect(nativeCheckbox).not.toBeChecked();
    expect(await run('nativeCalls')).toEqual([]);

    await nativeCheckbox.press('Space');
    await expect(nativeCheckbox).toBeChecked();
    expect(await run('nativeCalls')).toEqual([[true]]);

    await checkbox.press('Enter');
    await expect(checkbox).toHaveAttribute('aria-checked', 'false');
    expect(await run('childCalls')).toEqual([]);

    await checkbox.press('Space');
    await expect(checkbox).toHaveAttribute('aria-checked', 'true');
    expect(await run('childCalls')).toEqual([[true]]);
  });

  test('should restore uncontrolled state when its native form resets', async ({
    render,
    root,
    run,
  }) => {
    await render('formReset');
    const input = root.locator('input');

    await input.click();
    await expect(input).toBeChecked();

    await run('reset');
    await expect(input).not.toBeChecked();
    expect(await run('calls')).toEqual([[true], [false]]);
  });

  test('should honor caller cancellation for asChild keyboard presses', async ({
    render,
    root,
    run,
  }) => {
    await render('cancelledAsChildPress');
    const checkbox = root.locator('[data-slot="checkbox"]');

    await checkbox.press('Enter');
    await checkbox.press('Space');

    await expect(checkbox).toHaveAttribute('aria-checked', 'false');
    expect(await run('calls')).toEqual([]);
  });
});
