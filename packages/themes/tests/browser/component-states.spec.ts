import { expect, test } from "./fixtures";

test("hidden controls and layouts stay out of the page and focus order", async ({
  render,
  root,
}) => {
  await render("hidden");
  const hidden = root.locator("[hidden]");
  await expect(hidden).toHaveCount(5);
  expect(
    await hidden.evaluateAll((nodes) =>
      nodes
        .filter((node) => node.getClientRects().length)
        .map((node) => node.getAttribute("data-slot")),
    ),
  ).toEqual([]);
  await root.getByText("Visible").focus();
  await root.getByText("Save").evaluate((node) => (node as HTMLElement).focus());
  await expect(root.getByText("Visible")).toBeFocused();
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`mounted overlays stay hidden and unfocusable after exit with ${reducedMotion} motion`, async ({
    page,
    render,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await render("persistentOverlays");
    const trigger = page.getByRole("button", { name: "Open" });
    const layers = page.locator(
      '[data-slot="dialog-overlay"], [data-slot="dialog-content"], [data-slot="popover-content"]',
    );
    const expectClosed = async () => {
      await expect(layers).toHaveCount(3);
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((animation) => animation.finished)),
      );
      for (const layer of await layers.all()) {
        await expect(layer).toHaveAttribute("data-state", "closed");
        expect(await layer.isVisible()).toBe(false);
      }
      await trigger.focus();
      for (const name of ["Inside dialog", "Inside popover"]) {
        await page.getByLabel(name).focus();
        await expect(trigger).toBeFocused();
      }
      await page.keyboard.press("Tab");
      await expect(page.getByLabel("Inside dialog")).not.toBeFocused();
    };
    await expectClosed();
    for (const button of [trigger, page.getByRole("button", { name: "More" })]) {
      await button.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(button).toHaveAttribute("aria-expanded", "false");
      await expectClosed();
    }
  });
}

test("a tall popover fits the viewport and scrolls to its last action", async ({
  page,
  render,
}) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await render("tallPopover");
  const trigger = page.getByRole("button", { name: "Show details" });
  await trigger.click();
  const popover = page.getByRole("dialog");
  await expect(popover).toBeInViewport({ ratio: 1 });
  const action = popover.getByRole("button", { name: "Last action" });
  await action.focus();
  await expect(action).toBeInViewport({ ratio: 1 });
  expect(await popover.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("forced colors distinguish checked and pressed controls", async ({
  render,
  page,
  root,
  run,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await render("selection");
  const controls = ["checkbox", "radio-group-item", "toggle"].map((slot) =>
    root.locator(`[data-slot="${slot}"]`).first(),
  );
  const before = await Promise.all(
    controls.map((control) => control.screenshot({ animations: "disabled" })),
  );
  await run("select");
  for (const [index, control] of controls.entries()) {
    await expect(control).toHaveAttribute(index === 2 ? "aria-pressed" : "aria-checked", "true");
    const after = await control.screenshot({ animations: "disabled" });
    expect
      .soft(after.equals(before[index]!), (await control.getAttribute("data-slot")) ?? "")
      .toBe(false);
  }
});

test("other closed popup surfaces stay hidden when their exit animation finishes", async ({
  markup,
  root,
}) => {
  const slots = [
    "sheet-content",
    "dropdown-content",
    "menubar-content",
    "hover-card-content",
    "tooltip-content",
    "select-content",
  ];
  await markup(
    slots.map((slot) => `<div data-slot="${slot}" data-state="closed">Popup</div>`).join(""),
  );
  await root.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
  });
  for (const slot of slots) {
    expect.soft(await root.locator(`[data-slot="${slot}"]`).isVisible(), slot).toBe(false);
  }
});

test("switch and slider thumbs stay on their tracks in both directions", async ({
  root,
  render,
}) => {
  await render("directions");
  for (const dir of ["ltr", "rtl"]) {
    const container = root.locator(`[dir="${dir}"]`);
    const offset = await container.getByRole("switch").evaluate((node) => {
      const style = getComputedStyle(node, "::after");
      return new DOMMatrix(style.transform).m41;
    });
    expect.soft(dir === "rtl" ? -offset : offset).toBeGreaterThan(0);
    const distance = await container.evaluate((node) => {
      const thumb = node.querySelector('[data-slot="slider-thumb"]')!.getBoundingClientRect();
      const range = node.querySelector('[data-slot="slider-range"]')!.getBoundingClientRect();
      const edge = getComputedStyle(node).direction === "rtl" ? range.left : range.right;
      return Math.abs(thumb.left + thumb.width / 2 - edge);
    });
    expect.soft(distance).toBeLessThan(1);
  }
});

test("skeletons accept explicit heights smaller than their default", async ({ root, render }) => {
  await render("skeletons");
  expect(
    await root
      .locator('[data-slot="skeleton"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height)),
  ).toEqual([16, 6, 26]);
});
