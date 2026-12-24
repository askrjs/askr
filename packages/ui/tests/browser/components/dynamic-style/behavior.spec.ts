import { expect, test } from '../../fixtures';

test.describe('dynamic style rules', () => {
  test('should retain every mounted rule when the bounded cache is full', async ({
    render,
    run,
  }) => {
    await render('boundedCacheFull');

    const rules = await run<string | null>('run');

    expect(rules).toContain('[data-active-rule="0"]');
    expect(rules).toContain('[data-active-rule="512"]');
  });

  test('should keep rules during ref swaps and remove them after unmount', async ({
    render,
    run,
  }) => {
    await render('refSwapThenUnmount');

    const observed = await run<{
      afterSet: string;
      afterRefSwap: string;
      rulesAfterUnmount: string;
    }>('run');

    expect(observed.afterSet).toBe('42%');
    expect(observed.afterRefSwap).toBe('42%');
    expect(observed.rulesAfterUnmount).not.toContain('--test-dynamic-value');
  });

  test('should reject selector and declaration breakout input', async ({
    render,
    run,
  }) => {
    await render('breakoutInput');

    const observed = await run<{
      invalidAttributeError: string | null;
      selector: string;
      unsafeValueError: string | null;
    }>('run');

    expect(observed.invalidAttributeError).toContain(
      'Invalid dynamic style attribute'
    );
    expect(observed.selector).toContain('\\"');
    expect(observed.unsafeValueError).toContain('Unsafe dynamic CSS value');
  });

  test('should isolate registries by nonce and remove empty registry elements', async ({
    render,
    run,
  }) => {
    await render('nonceRegistries');

    const observed = await run<{
      hasFirst: boolean;
      hasSecond: boolean;
      firstRules: string | null;
      remaining: number;
    }>('run');

    expect(observed.hasFirst).toBe(true);
    expect(observed.hasSecond).toBe(true);
    expect(observed.firstRules).not.toContain('.nonce-second');
    expect(observed.remaining).toBe(0);
  });
});

test('should style components rendered in a shadow root', async ({
  render,
  run,
}) => {
  await render('inShadowRoot');

  await expect
    .poll(() => run('read'))
    .toEqual({ height: 10000, row: 50, slider: '25%', progress: '40%' });
});

test('should style shadow roots mounted one at a time', async ({
  render,
  run,
}) => {
  await render('manyShadowRoots');
  const values = [10, 20, 30, 40, 50];
  for (const value of values) await run('mount', value);

  await expect
    .poll(() => run('read'))
    .toEqual(values.map((value) => `${value}%`));
});

test('should keep a component styled as it changes place and style', async ({
  render,
  run,
}) => {
  await render('movingProgress');
  const red = 'rgb(200, 0, 0)';
  const reads = (value: string, color: string) =>
    expect.poll(() => run('read')).toEqual({ value, color });

  // Rendered before the host is in the document.
  await run('connect');
  await reads('40%', 'rgb(1, 2, 3)');

  await run('update', 50, `color: ${red}`);
  await reads('50%', red);

  await run('toFrame');
  await run('update', 60);
  await reads('60%', red);

  await run('toDocument');
  await run('update', 60);
  await reads('60%', red);
  await run('update', 70);
  await reads('70%', red);
});

test('should style a shadow root under a strict content policy', async ({
  page,
  render,
  run,
}) => {
  // The browser reports the styles it refuses; none may be ours.
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as { refused?: string[] }).refused ??= [];
      (window as { refused?: string[] }).refused!.push(event.violatedDirective);
    });
  });
  await render('strictPolicy');

  await expect.poll(() => run('read')).toEqual({ height: 10000, row: 50 });
  expect(
    await page.evaluate(() => (window as { refused?: string[] }).refused ?? [])
  ).toEqual([]);
});

test('should lay out a virtual table in a shadow root', async ({
  render,
  run,
}) => {
  await render('tableInShadowRoot');
  const layout = {
    content: 40030,
    header: 30,
    row: 40,
    column: 120,
    head: 'sticky',
  };

  await expect.poll(() => run('read')).toMatchObject({ row: 40, header: 30 });
  await run('scroll', 20000);
  await expect
    .poll(() => run('read'))
    .toMatchObject({
      content: layout.content,
      row: layout.row,
      head: layout.head,
    });
});

for (const verifyMarkup of [true, false]) {
  test(`should hydrate inside a declarative shadow root, verifyMarkup ${verifyMarkup}`, async ({
    render,
    run,
  }) => {
    await render('hydratedShadowRoot');

    expect(await run('run', verifyMarkup)).toEqual({
      value: '40%',
      content: 240,
    });
  });
}

test('should clear a column width that is removed in a shadow root', async ({
  render,
  run,
}) => {
  await render('tableInShadowRoot');
  await expect.poll(() => run('columnWidths')).toEqual(['120px', '120px']);

  await run('setWidth');

  await expect.poll(() => run('columnWidths')).toEqual(['', '']);
});
