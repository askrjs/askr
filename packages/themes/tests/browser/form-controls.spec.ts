import { expect, test } from "./fixtures";

test("vertical input groups keep native heights and round the outer corners", async ({
  render,
  root,
}) => {
  await render("stackedInputs");
  const [regular, top, bottom] = await root.locator("input").evaluateAll((nodes) =>
    nodes.map((node) => {
      const css = getComputedStyle(node);
      return {
        height: node.getBoundingClientRect().height,
        corners: [
          css.borderTopLeftRadius,
          css.borderTopRightRadius,
          css.borderBottomRightRadius,
          css.borderBottomLeftRadius,
        ],
      };
    }),
  );
  const radius = regular!.corners[0];
  expect(Number.parseFloat(radius!)).toBeGreaterThan(0);
  expect(top).toEqual({ height: regular!.height, corners: [radius, radius, "0px", "0px"] });
  expect(bottom).toEqual({ height: regular!.height, corners: ["0px", "0px", radius, radius] });
});

test("disabled sidebar links suppress activation and leave the tab order", async ({
  render,
  root,
  run,
  page,
}) => {
  await render("disabledLinks");
  const links = root.locator('a[href="#disabled"]');
  await expect(links).toHaveCount(5);
  for (const link of await links.all()) {
    await link.press("Enter");
    await link.evaluate((anchor: HTMLAnchorElement) => anchor.click());
  }
  expect(await run("calls")).toEqual([]);
  expect(new URL(page.url()).hash).toBe("");
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute("aria-disabled", "true");
    await expect(link).toHaveJSProperty("tabIndex", -1);
  }
  await root.getByText("Enabled").press("Enter");
  expect(await run("calls")).toEqual(["enabled"]);
  expect(new URL(page.url()).hash).toBe("#enabled");
});
