import { expect, test } from "./fixtures";

// A required `Switch` marks itself this way while its submission input holds
// the focus, and has to look the same as a focused one.
test("should ring a stand-in switch as a focused one in forced colors", async ({
  markup,
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await markup(`
    <div data-theme="light">
      <button data-slot="switch" aria-label="focused"></button>
      <button data-slot="switch" aria-label="standing in" data-focus-visible="true"></button>
    </div>
  `);
  const ring = (name: string) =>
    page.getByRole("button", { name }).evaluate((node) => {
      const style = getComputedStyle(node);
      return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset];
    });
  // WebKit's Tab passes buttons by.
  await page.keyboard.press("Shift");
  await page.getByRole("button", { name: "focused" }).focus();

  await expect.poll(async () => (await ring("focused"))[1]).toBe("2px");
  expect(await ring("standing in")).toEqual(await ring("focused"));
});
