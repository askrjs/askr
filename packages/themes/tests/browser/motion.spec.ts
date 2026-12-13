import { expect, test } from "./fixtures";
test("dialog releases focus while its visual exit reverses", async ({ page, render }) => {
  await render("overlay");
  const trigger = page.getByText("Open");
  await trigger.click();
  const dialog = page.locator('[data-slot="dialog-content"]');
  await expect(dialog).toHaveAttribute("data-ak-motion", "expressive");
  await expect(dialog).toHaveAttribute("data-motion-phase", "open");
  const node = await dialog.elementHandle();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  expect(
    await dialog.evaluate((el) => [el.hasAttribute("inert"), getComputedStyle(el).pointerEvents]),
  ).toEqual([true, "none"]);
  const opacity = await dialog.evaluate((el) => {
    for (const effect of el.getAnimations()) effect.currentTime = 70;
    return Number(getComputedStyle(el).opacity);
  });
  expect(opacity).toBeGreaterThan(0);
  expect(opacity).toBeLessThan(1);
  await trigger.evaluate((el) => (el as HTMLElement).click());
  await expect(dialog).toHaveAttribute("data-motion-phase", "open");
  expect(await node?.evaluate((el) => el.isConnected)).toBe(true);
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(dialog).toHaveCount(0);
});
for (const side of ["left", "right", "top", "bottom"] as const)
  test("sheet " + side, async ({ page, render }) => {
    await render("overlay", side);
    await page.getByText("Open").click();
    const panel = page.locator('[data-slot="sheet-content"]');
    await expect(panel).toHaveAttribute("data-motion-phase", "open");
    expect(
      await panel.evaluate(
        (node, side) =>
          node.getBoundingClientRect()[side] -
          (side === "right" ? innerWidth : side === "bottom" ? innerHeight : 0),
        side,
      ),
    ).toBeCloseTo(0);
  });

test("keyed rows move, retain focus, leave layout and reverse removal", async ({
  page,
  render,
}) => {
  await render("collection");
  const input = (name: string) => page.getByRole("textbox", { name, exact: true });
  const a = await input("a").elementHandle();
  const b = await input("b").elementHandle();
  await input("b").fill("draft");
  await expect(page.locator("li[data-motion-phase=open]")).toHaveCount(3);
  const { before, during, position, focused } = await page.evaluate(async () => {
    const [first, second, third] = document.querySelectorAll("li");
    const input = second.querySelector("input");
    const before = third.getBoundingClientRect().y;
    const buttons = Array.from(document.querySelectorAll("button"));
    const click = (label: string) =>
      buttons.find((button) => button.textContent === label)!.click();
    click("Edit");
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const position = getComputedStyle(first).position;
    const focused = document.activeElement === input;
    for (const effect of third.getAnimations()) effect.currentTime = 80;
    const during = third.getBoundingClientRect().y;
    click("Undo");
    return { before, during, position, focused };
  });
  expect(focused).toBe(true);
  expect(position).toBe("absolute");
  await expect(input("a")).toBeVisible();
  expect(await a!.evaluate((el) => el.isConnected)).toBe(true);
  await expect(page.locator("li")).toHaveCount(3);
  await page.getByText("Edit").click();
  await expect(page.locator('input[aria-label="a"]')).toHaveCount(0);
  await expect(input("b")).toHaveValue("draft");
  expect(await b!.evaluate((el) => el.isConnected)).toBe(true);
  await expect.poll(async () => (await input("c").boundingBox())!.y).toBeLessThan(during);
  expect(during).toBeLessThan(before);
});
test("disclosure measures content, restores auto height and respects changes to motion", async ({
  page,
  render,
}) => {
  await render("collection");
  const box = page.locator('[data-motion-effect="collapse"]');
  await expect(box).toBeHidden();
  await page.getByText("Toggle").click();
  const height = await box.evaluate((node) => {
    for (const effect of node.getAnimations()) effect.currentTime = 35;
    return node.getBoundingClientRect().height;
  });
  expect(height).toBeGreaterThan(0);
  expect(height).toBeLessThan(100);
  await page.getByText("Grow").click();
  await expect(box).toHaveCSS("height", "180px");
  await page.getByText("Toggle").click();
  await page.getByText("Toggle").click();
  await expect(box).toHaveCSS("height", "180px");
  await page.getByText("Disable").click();
  await expect(page.locator("html")).toHaveAttribute("data-ak-motion", "none");
  await page.getByText("Toggle").click();
  await expect(box).toBeHidden();
  await page.getByText("Default").click();
  await expect(page.locator("html")).toHaveAttribute("data-ak-motion", "default");
});
test("the selection indicator follows the active link", async ({ render, page }) => {
  await render("collection");
  const tabs = page.locator('[data-slot="tabs"]');
  const left = () => tabs.evaluate((nav) => parseFloat(getComputedStyle(nav, "::after").left));
  const start = await left();
  await page.getByText("Toggle").click();
  await expect.poll(left).toBeGreaterThan(start);
  await expect(page.getByText("Two")).toHaveAttribute("aria-current", "page");
});
test("collision positioning survives exit and loading feedback stops immediately", async ({
  page,
  render,
}) => {
  await render("feedback");
  await page.getByText("Options").click();
  const panel = page.locator('[data-slot="popover-content"]');
  await expect(panel).toHaveAttribute("data-side", "top");
  await expect(panel).toHaveAttribute("data-motion-phase", "open");
  const before = await panel.evaluate((node) => [
    getComputedStyle(node).top,
    getComputedStyle(node).left,
  ]);
  await page.keyboard.press("Escape");
  const closing = await panel.evaluate((node) => [
    getComputedStyle(node).top,
    getComputedStyle(node).left,
  ]);
  expect(closing).toEqual(before);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(panel).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
  await page.getByText("Details").click();
  await expect(page.getByText("Example")).toBeVisible();
  await page.getByText("Details").click();
  await expect(page.getByText("Example")).toHaveCount(0);
});
test("toast exits toward inline end and its sibling moves into the gap", async ({
  page,
  render,
}) => {
  await render("feedback");
  const rows = page.locator('[data-slot="toast"]');
  await expect(rows.last()).toHaveAttribute("data-motion-phase", "open");
  const start = (await rows.first().boundingBox())!.y;
  const left = (await rows.last().boundingBox())!.x;
  await page.getByText("Dismiss").click();
  const dx = await rows.last().evaluate((node) => {
    for (const effect of node.getAnimations()) effect.currentTime = 90;
    return node.getBoundingClientRect().x;
  });
  expect(dx).toBeLessThan(left);
  await expect(rows).toHaveCount(1);
  await expect
    .poll(() =>
      rows
        .first()
        .evaluate((node) =>
          node.getAnimations().some((effect) => !("transitionProperty" in effect)),
        ),
    )
    .toBe(true);
  await expect.poll(() => rows.first().evaluate((node) => node.getAnimations().length)).toBe(0);
  expect((await rows.first().boundingBox())!.y).toBeGreaterThan(start);
});
test("owner removal cancels only owned effects and preserves the child transform", async ({
  page,
  render,
}) => {
  await render("controlled");
  const article = page.locator("article");
  await expect(article).toHaveAttribute("data-motion-phase", "open");
  const node = await article.elementHandle();
  expect(await article.evaluate((el) => getComputedStyle(el).transform)).not.toBe("none");
  await page.getByText("Change").evaluate((el) => (el as HTMLElement).click());
  await expect(article).toHaveAttribute("inert", "");
  await page.getByText("Remove").evaluate((el) => (el as HTMLElement).click());
  await expect(article).toHaveCount(0);
  expect(await node!.evaluate((el) => el.getAnimations().length)).toBe(0);
});

for (const unsupported of [false, true]) {
  test(
    "opted-in navigation preserves history " +
      (unsupported ? "without view transitions" : "with native browser support"),
    async ({ page, render }) => {
      await render("navigation", unsupported);
      await page.getByRole("link").click();
      await expect(page.getByRole("heading")).toHaveText("Destination");
      await page.goBack();
      await expect(page.getByRole("link")).toBeVisible();
    },
  );
}
test("nested dialogs release only the closing layer", async ({ page, render }) => {
  await render("nested");
  await page.getByText("Outer", { exact: true }).click();
  const inner = page.getByText("Inner", { exact: true });
  await inner.click();
  const dialogs = page.locator('[data-slot="dialog-content"]');
  await expect(dialogs.last()).toHaveAttribute("data-motion-phase", "open");
  await page.keyboard.press("Escape");
  await expect(inner).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByText("Outer", { exact: true })).toBeFocused();
  await expect(dialogs).toHaveCount(0);
});

test("rapid list reversals release departing rows without idle layout work", async ({
  page,
  render,
}) => {
  await render("collection");
  const metrics = await page.evaluate(async () => {
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "style-src-attr 'none'";
    document.head.append(policy);
    const violations: string[] = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      violations.push(event.violatedDirective),
    );
    const buttons = Array.from(document.querySelectorAll("button"));
    const click = (label: string) =>
      buttons.find((button) => button.textContent === label)!.click();
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const settle = async () => {
      await frame();
      await Promise.allSettled(document.getAnimations().map((effect) => effect.finished));
      await frame();
    };
    await settle();
    const original = Element.prototype.getBoundingClientRect;
    let reads = 0;
    Element.prototype.getBoundingClientRect = function () {
      if (this.matches('[data-slot="motion-row"]')) reads++;
      return original.call(this);
    };
    try {
      const removed = document.querySelector("li")!;
      for (let i = 0; i < 6; i++) {
        click("Edit");
        await frame();
        click("Undo");
        await frame();
      }
      click("Edit");
      await settle();
      const after = reads;
      await frame();
      await frame();
      return {
        remaining: document.querySelectorAll("li").length,
        detached: !removed.isConnected,
        idleReads: reads - after,
        running: document.getAnimations().length,
        violations,
      };
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });
  expect(metrics).toEqual({
    remaining: 3,
    detached: true,
    idleReads: 0,
    running: 0,
    violations: [],
  });
});

test("preset timing follows the nearest scope and reduced motion overrides every scope", async ({
  page,
  markup,
  root,
}) => {
  const presets = ["none", "subtle", "default", "expressive"];
  await markup(
    '<div data-ak-motion="none">' +
      presets.map((preset) => '<div data-ak-motion="' + preset + '"><span></span></div>').join("") +
      "</div>",
  );
  const timings = () =>
    root.locator("span").evaluateAll((nodes) =>
      nodes.map((node) =>
        ["fast", "normal", "slow"].map((key) =>
          getComputedStyle(node)
            .getPropertyValue("--ak-duration-" + key)
            .trim(),
        ),
      ),
    );
  await expect.poll(timings).toEqual([
    ["0ms", "0ms", "0ms"],
    ["100ms", "150ms", "220ms"],
    ["160ms", "220ms", "320ms"],
    ["180ms", "280ms", "400ms"],
  ]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(timings).toEqual(presets.map(() => ["0ms", "0ms", "0ms"]));
});

test("a descendant loop and an unrelated finite effect cannot retain an exiting host", async ({
  page,
  render,
}) => {
  await render("controlled");
  const article = page.locator("article");
  await expect(article).toHaveAttribute("data-motion-phase", "open");
  await article.evaluate((node) => {
    node.animate([{ color: "blue" }, { color: "red" }], 30000);
    node.firstElementChild!.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 500,
      iterations: Infinity,
    });
  });
  await page.getByText("Change").evaluate((el) => (el as HTMLElement).click());
  await expect(article).toHaveCount(0, { timeout: 2000 });
});

test("disabling motion stops an in-progress keyed move", async ({ page, render }) => {
  await render("collection");
  await expect(page.locator("li[data-motion-phase=open]")).toHaveCount(3);
  const result = await page.evaluate(async () => {
    const row = document.querySelectorAll("li")[2];
    const click = (label: string) =>
      Array.from(document.querySelectorAll("button"))
        .find((el) => el.textContent === label)!
        .click();
    click("Edit");
    await new Promise(requestAnimationFrame);
    const moves = row.getAnimations().filter((effect) => !("transitionProperty" in effect));
    for (const effect of moves) effect.pause();
    click("Disable");
    await new Promise(requestAnimationFrame);
    return moves.map((effect) => effect.playState);
  });
  expect(result).toEqual(["idle"]);
});
