import { expect, test } from "./fixtures";

function columnCount(value: string): number {
  return value.split(/\s+/u).filter(Boolean).length;
}

test.describe("responsive and visual theme contracts", () => {
  test("responsive Block spacing, borders and wrapping follow each breakpoint", async ({
    page,
    render,
    root,
  }) => {
    await render("blockBreakpoints");
    for (const [name, width] of [
      ["base", 500],
      ["sm", 640],
      ["md", 768],
      ["lg", 1024],
      ["xl", 1280],
    ] as const) {
      await page.setViewportSize({ width, height: 850 });
      const [responsive, axes, fixed] = await root.evaluate(
        (node, name) =>
          ["responsive", "axes", name].map((id) => {
            const s = getComputedStyle(node.querySelector("#" + id)!);
            return {
              padding: s.padding,
              margin: s.margin,
              border: s.borderWidth,
              wrap: s.flexWrap,
              paddingX: s.paddingLeft,
              paddingY: s.paddingTop,
              marginX: s.marginLeft,
              marginY: s.marginTop,
              right: s.borderRightWidth,
              left: s.borderLeftWidth,
            };
          }),
        name,
      );
      expect.soft(responsive, name).toEqual(fixed);
      expect.soft(axes, name).toMatchObject({
        paddingX: "0px",
        paddingY: fixed!.paddingY,
        marginX: fixed!.marginX,
        marginY: "0px",
        right: "0px",
        left: fixed!.left,
      });
    }
  });

  test("nested Grid and Block layout props are independent of ancestor breakpoints", async ({
    render,
    root,
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await render("nestedLayouts");
    for (const family of ["Grid", "Default", "Block"]) {
      const [nested, isolated] = await root.evaluate(
        (node, family) =>
          ["nested", "isolated"].map((prefix) => {
            const s = getComputedStyle(node.querySelector("#" + prefix + family)!);
            return {
              columns: s.gridTemplateColumns.split(" ").length,
              gap: s.gap,
              align: s.alignItems,
              padding: s.padding,
              margin: s.margin,
              zIndex: s.zIndex,
              top: s.top,
              radius: s.borderRadius,
              border: s.borderBottomWidth,
            };
          }),
        family,
      );
      expect.soft(nested, family).toEqual(isolated);
    }
  });

  test("should preserve layout invariants given responsive components when crossing breakpoints", async ({
    render,
    page,
    root,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await render("responsiveLayout");

    const block = root.locator(".responsive-block");
    const grid = root.locator(".responsive-grid");
    const content = root.locator(".responsive-container");
    const section = root.locator(".responsive-section");
    const toolbar = root.locator('[data-slot="toolbar"]');
    const pageHeader = root.locator('[data-slot="page-header"]');

    const mobilePadding = Number.parseFloat(
      await content.evaluate((element) => getComputedStyle(element).paddingInlineStart),
    );
    const mobileSectionPadding = Number.parseFloat(
      await section.evaluate((element) => getComputedStyle(element).paddingBlockStart),
    );

    await expect(block).toHaveCSS("flex-direction", "column");
    await expect(section).toHaveCSS("flex-direction", "column");
    await expect(toolbar).toHaveCSS("flex-direction", "column");
    await expect(pageHeader).toHaveCSS("flex-direction", "column");
    expect(
      columnCount(await grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns)),
    ).toBe(1);

    const overflow = await content.evaluate((element) => {
      const contentRight = element.getBoundingClientRect().right;
      return {
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        overflowDetails: [element, ...element.querySelectorAll<HTMLElement>("*")]
          .map((node) => ({
            slot: node.getAttribute("data-slot") ?? node.tagName.toLowerCase(),
            clientWidth: node.clientWidth,
            scrollWidth: node.scrollWidth,
            right: Math.round(node.getBoundingClientRect().right),
          }))
          .filter((entry) => entry.scrollWidth > entry.clientWidth || entry.right > contentRight),
      };
    });
    // `overflowDetails` rides along in the assertion so a failure still names the
    // slot that overflowed, the way the original failure message did.
    expect({
      overflowing: overflow.scrollWidth > overflow.clientWidth,
      scrollWidth: overflow.scrollWidth,
      clientWidth: overflow.clientWidth,
      overflowDetails: overflow.overflowDetails,
    }).toEqual({
      overflowing: false,
      scrollWidth: overflow.scrollWidth,
      clientWidth: overflow.clientWidth,
      overflowDetails: overflow.overflowDetails,
    });

    await page.setViewportSize({ width: 1024, height: 900 });

    await expect(block).toHaveCSS("flex-direction", "row");
    await expect(toolbar).toHaveCSS("flex-direction", "row");
    await expect(pageHeader).toHaveCSS("flex-direction", "row");
    await expect
      .poll(async () =>
        columnCount(
          await grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns),
        ),
      )
      .toBe(3);
    expect(
      Number.parseFloat(
        await content.evaluate((element) => getComputedStyle(element).paddingInlineStart),
      ),
    ).toBeGreaterThan(mobilePadding);
    expect(
      Number.parseFloat(
        await section.evaluate((element) => getComputedStyle(element).paddingBlockStart),
      ),
    ).toBeGreaterThan(mobileSectionPadding);
  });

  test("should let Page content occupy the available container width", async ({ render, root }) => {
    await render("pageWidth");

    const pageContainer = root.locator('[data-slot="container"]');
    const pageContent = pageContainer.locator('[data-slot="block"]').first();
    const grid = root.locator(".page-grid");

    const widths = await pageContainer.evaluate((element) => ({
      container: element.getBoundingClientRect().width,
      content: element.querySelector<HTMLElement>('[data-slot="block"]')!.getBoundingClientRect()
        .width,
    }));
    await expect(pageContent).toBeVisible();

    expect(widths.content).toBeGreaterThan(widths.container * 0.8);
    expect((await grid.boundingBox())!.width).toBeGreaterThan(0);
    expect(
      columnCount(await grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns)),
    ).toBe(2);
  });

  test("should let nested Blocks shrink inside a constrained row", async ({ render, root }) => {
    await render("blockShrink");

    const row = root.locator(".constrained-row");
    const shrinkingChild = root.locator(".shrinking-child");
    const explicitAuto = root.locator(".explicit-auto");

    await expect(shrinkingChild).toHaveCSS("min-width", "0px");
    const rights = await row.evaluate((element) => ({
      row: element.getBoundingClientRect().right,
      child: element.querySelector<HTMLElement>(".shrinking-child")!.getBoundingClientRect().right,
    }));
    expect(rights.child).toBeLessThanOrEqual(rights.row);
    await expect(explicitAuto).toHaveCSS("min-width", "auto");
  });

  test("should keep form control states readable in the default theme", async ({
    render,
    root,
  }) => {
    await render("formStates");

    const styles = await root.evaluate((element) => {
      const read = (label: string): HTMLInputElement =>
        element.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
      const invalid = read("Invalid field");
      const disabled = read("Disabled field");
      const readonly = read("Readonly field");
      const placeholder = read("Placeholder field");
      return {
        invalidBorderColor: getComputedStyle(invalid).borderColor,
        disabledOpacity: getComputedStyle(disabled).opacity,
        disabledPointerEvents: getComputedStyle(disabled).pointerEvents,
        readonlyBorderColor: getComputedStyle(readonly).borderColor,
        readonlyColor: getComputedStyle(readonly).color,
        readonlyOpacity: getComputedStyle(readonly).opacity,
        placeholderColor: getComputedStyle(placeholder, "::placeholder").color,
      };
    });

    expect(styles.invalidBorderColor).not.toBe(styles.readonlyBorderColor);
    expect(styles.disabledOpacity).toBe("1");
    expect(styles.disabledPointerEvents).toBe("none");
    expect(styles.readonlyColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(styles.readonlyOpacity).toBe("1");
    expect(styles.placeholderColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("should preserve table readability with long content at narrow widths", async ({
    render,
    page,
    root,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await render("narrowTable");

    const wrapper = root.locator(".table-width");
    const table = root.locator('[data-slot="table"]');
    const heading = root.locator('[data-slot="table-header-cell"]').first();
    const cell = root.locator('[data-slot="table-cell"]').first();

    await expect(table).toHaveCSS("table-layout", "auto");
    await expect(wrapper).toHaveCSS("overflow-x", "auto");
    await expect(heading).toHaveCSS("white-space", "normal");
    await expect(cell).toHaveCSS("white-space", "normal");
  });

  test("should layer and focus a dropdown opened from a dialog inside a sidebar", async ({
    render,
    page,
    root,
  }) => {
    await render("nestedOverlays");

    await root.locator('[aria-haspopup="dialog"]').click();

    const dialog = page.locator('[data-slot="dialog-content"]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-slot="dropdown-trigger"]').click();

    const menu = page.locator('[data-slot="dropdown-content"][aria-label="Dialog actions"]');
    await expect(menu).toHaveCount(1);

    const layers = await menu.evaluate((element) => ({
      menuZIndex: Number.parseInt(getComputedStyle(element).zIndex, 10),
      dialogZIndex: Number.parseInt(
        getComputedStyle(document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!)
          .zIndex,
        10,
      ),
      holdsFocus: element === document.activeElement || element.contains(document.activeElement),
    }));

    expect(layers.menuZIndex).toBeGreaterThan(layers.dialogZIndex);
    expect(layers.holdsFocus).toBe(true);
  });

  test("should preserve intent layout geometry without narrow viewport overflow", async ({
    render,
    page,
    root,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await render("intentLayouts");

    const geometry = await root.evaluate((element) => {
      const stack = element.querySelector<HTMLElement>('[data-test="stack"]')!;
      const cluster = element.querySelector<HTMLElement>('[data-test="cluster"]')!;
      const center = element.querySelector<HTMLElement>('[data-test="center"]')!;
      const clusterChildren = [...cluster.children] as HTMLElement[];
      const centerBounds = center.getBoundingClientRect();
      const centeredChild = center.firstElementChild!.getBoundingClientRect();
      return {
        stackScrollWidth: stack.scrollWidth,
        stackClientWidth: stack.clientWidth,
        firstChildTop: clusterChildren[0]!.getBoundingClientRect().top,
        secondChildTop: clusterChildren[1]!.getBoundingClientRect().top,
        horizontalOffset: Math.abs(
          centeredChild.left +
            centeredChild.width / 2 -
            (centerBounds.left + centerBounds.width / 2),
        ),
        verticalOffset: Math.abs(
          centeredChild.top +
            centeredChild.height / 2 -
            (centerBounds.top + centerBounds.height / 2),
        ),
      };
    });

    expect(geometry.stackScrollWidth).toBeLessThanOrEqual(geometry.stackClientWidth);
    expect(geometry.secondChildTop).toBeGreaterThan(geometry.firstChildTop);
    expect(geometry.horizontalOffset).toBeLessThanOrEqual(1);
    expect(geometry.verticalOffset).toBeLessThanOrEqual(1);
  });
});
