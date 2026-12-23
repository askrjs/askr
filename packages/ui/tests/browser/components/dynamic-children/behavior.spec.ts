import { expect, type Page, test } from '../../fixtures';

const MODES = ['map', 'for'] as const;

/**
 * Moves the pointer off the mounted tree. The harness has no body margin, so
 * the first menubar trigger sits at (0, 0), which is where the pointer starts.
 * Headless Chromium on Linux fires hover events at the resting pointer after
 * layout changes, and an open menubar switches to a trigger the pointer
 * enters (standard menubar hover behavior). That would open the first menu
 * instead of the one the test clicked. The vitest original rendered inside an
 * offset iframe and never had the pointer over a trigger.
 */
async function parkPointer(page: Page): Promise<void> {
  const viewport = page.viewportSize();
  await page.mouse.move(
    (viewport?.width ?? 1280) - 1,
    (viewport?.height ?? 900) - 1
  );
}

interface Controls {
  alpha: string | null;
  beta: string | null;
}

test.describe('dynamic children context contract', () => {
  test('should support mapped and For-rendered Accordion items', async ({
    render,
    root,
  }) => {
    await render('accordionItems');

    for (const mode of MODES) {
      await root
        .getByRole('button', { name: `Two ${mode}`, exact: true })
        .click();
    }

    for (const mode of MODES) {
      await expect(
        root.getByRole('button', { name: `Two ${mode}`, exact: true })
      ).toHaveAttribute('aria-expanded', 'true');
    }
  });

  test('should support mapped and For-rendered RadioGroup items', async ({
    render,
    root,
  }) => {
    await render('radioGroupItems');

    for (const mode of MODES) {
      await root
        .getByRole('radio', { name: `Two ${mode}`, exact: true })
        .click();
    }

    for (const mode of MODES) {
      await expect(
        root.getByRole('radio', { name: `Two ${mode}`, exact: true })
      ).toHaveAttribute('aria-checked', 'true');
    }
  });

  test('should support mapped and For-rendered Menu items', async ({
    render,
    root,
  }) => {
    await render('menuItems');

    for (const mode of MODES) {
      const items = root
        .locator('[role="menuitem"]')
        .filter({ hasText: new RegExp(`${mode}$`) });
      await expect(items).toHaveCount(2);
      await expect(items.nth(0)).toHaveAttribute('tabindex', '0');
      await expect(items.nth(1)).toHaveAttribute('tabindex', '-1');
    }
  });

  test('should support mapped and For-rendered Dropdown items', async ({
    render,
    root,
  }) => {
    await render('dropdownItems');

    for (const mode of MODES) {
      const items = root
        .locator('[role="menuitem"]')
        .filter({ hasText: new RegExp(`${mode}$`) });
      await expect(items).toHaveCount(2);
      await expect(items.nth(0)).toHaveAttribute('tabindex', '0');
      await expect(items.nth(1)).toHaveAttribute('tabindex', '-1');
    }
  });

  test('should support mapped and For-rendered Select items', async ({
    render,
    root,
    run,
  }) => {
    await render('selectItems');

    await run('clickTwoOptions');

    for (const mode of MODES) {
      await expect(root.locator(`input[name="${mode}"]`)).toHaveValue('two');
    }
  });

  test('should support mapped and For-rendered Menubar menus and items', async ({
    page,
    render,
    run,
  }) => {
    await render('menubarMenusAndItems');
    await parkPointer(page);

    await run('clickTwoTriggers');

    expect(
      await run<
        Array<{
          mode: string;
          triggers: number;
          actions: number;
          hasOneOneAction: boolean;
        }>
      >('report')
    ).toEqual(
      MODES.map((mode) => ({
        mode,
        triggers: 2,
        actions: 2,
        hasOneOneAction: false,
      }))
    );
  });

  test('should preserve mapped and For-rendered Accordion identity across reorder and clear/refill', async ({
    render,
    root,
    run,
  }) => {
    for (const mode of MODES) {
      await test.step(mode, async () => {
        await render('accordionIdentity', { mode });

        const { alpha: alphaControls, beta: betaControls } =
          await run<Controls>('controls');

        expect(betaControls).toBeTruthy();
        expect(alphaControls).toBeTruthy();
        expect(betaControls).not.toBe(alphaControls);

        await expect(root).toContainText(`Beta content ${mode}`);

        await run('reorderAndAppend');

        expect(await run<Controls>('controls')).toEqual({
          alpha: alphaControls,
          beta: betaControls,
        });
        expect(await run<number>('countById', betaControls)).toBe(1);
        expect(await run<string>('text')).toContain(`Beta content ${mode}`);

        await run('clear');

        const cleared = await run<string>('text');
        expect(cleared).not.toContain('Beta content');
        expect(cleared).not.toContain('Gamma content');

        await run('refill');

        expect(await run<Controls>('controls')).toEqual({
          alpha: alphaControls,
          beta: betaControls,
        });
        expect(await run<string>('text')).toContain(`Beta content ${mode}`);
      });
    }
  });

  test('should preserve static siblings while mapped and For-rendered Dropdown items re-shuffle', async ({
    render,
    run,
  }) => {
    for (const mode of MODES) {
      await test.step(mode, async () => {
        await render('dropdownReshuffle', { mode });

        expect(await run<boolean>('hasTrigger')).toBe(true);
        expect(await run('siblings')).toEqual({
          prefix: 'prefix',
          suffix: 'suffix',
        });
        expect(await run<boolean>('hasItem', 'Three')).toBe(true);

        await run('reverse');
        expect(await run('items')).toEqual([
          `Three ${mode}`,
          `Two ${mode}`,
          `One ${mode}`,
        ]);

        await run('onlyTwo');
        expect(await run('items')).toEqual([`Two ${mode}`]);

        await run('restore');
        expect(await run('items')).toEqual([
          `One ${mode}`,
          `Two ${mode}`,
          `Three ${mode}`,
        ]);
        expect(await run('siblings')).toEqual({
          prefix: 'prefix',
          suffix: 'suffix',
        });
      });
    }
  });

  test('should keep dynamic Menubar identities stable across reorder and removal', async ({
    page,
    render,
    run,
  }) => {
    await render('menubarIdentity');
    await parkPointer(page);

    const ids = await run<Controls>('triggers');
    expect(ids.alpha).toBeTruthy();
    expect(ids.beta).toBeTruthy();
    expect(ids.alpha).not.toBe(ids.beta);

    // Only an open trigger has `aria-controls`, so open each menu in turn.
    await run('clickAlpha');
    const alphaControls = (await run<Controls>('controls')).alpha!;
    expect(alphaControls).toBeTruthy();
    expect(await run<boolean>('controlsItsMenu', 'Alpha')).toBe(true);

    await run('clickBeta');
    const betaControls = (await run<Controls>('controls')).beta!;
    expect(betaControls).toBeTruthy();
    expect(betaControls).not.toBe(alphaControls);
    expect(await run<Controls>('controls')).toEqual({
      alpha: null,
      beta: betaControls,
    });
    expect(await run<string>('bodyText')).not.toContain('Alpha action');
    expect(await run<number>('menuContentCount', ids.beta)).toBe(1);
    expect(await run<boolean>('controlsItsMenu', 'Beta')).toBe(true);

    await run('reorder');

    expect(await run<string>('bodyText')).not.toContain('Alpha action');
    expect(await run<Controls>('triggers')).toEqual(ids);
    expect(await run<Controls>('controls')).toEqual({
      alpha: null,
      beta: betaControls,
    });
    expect(await run<boolean>('controlsItsMenu', 'Beta')).toBe(true);

    await run('removeBeta');

    expect((await run<Controls>('triggers')).alpha).toBe(ids.alpha);
    expect((await run<Controls>('controls')).alpha).toBeNull();
    const afterRemoval = await run<string>('bodyText');
    expect(afterRemoval).not.toContain('Alpha action');
    expect(afterRemoval).not.toContain('Beta action');
    expect(await run<number>('menuContentCount', ids.beta)).toBe(0);

    await run('restore');

    expect(await run<Controls>('triggers')).toEqual(ids);
    await run('clickAlpha');
    expect(await run<Controls>('controls')).toEqual({
      alpha: alphaControls,
      beta: null,
    });
    expect(await run<boolean>('controlsItsMenu', 'Alpha')).toBe(true);
  });

  test('should reject duplicate dynamic Menubar values', async ({
    render,
    run,
  }) => {
    await render('duplicateMenubarValues');

    expect(await run<string | null>('error')).toMatch(
      /MenubarMenu values must be unique/
    );
  });

  test('should support mapped and For-rendered Slider parts', async ({
    render,
    root,
  }) => {
    await render('sliderParts');

    for (const mode of MODES) {
      await expect(
        root.locator(`[aria-label="${mode} value"]`)
      ).toHaveAttribute('aria-valuenow', '25');
    }
  });
});
