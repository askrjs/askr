import { expect, test } from "./fixtures";

for (const [dir, x] of [
  ["ltr", 1],
  ["rtl", -1],
] as const) {
  test(`should point the submenu chevron to where the ${dir} submenu opens`, async ({
    markup,
    root,
  }) => {
    await markup(`
      <div data-theme="light" dir="${dir}">
        <button data-slot="menubar-sub-trigger">Share</button>
      </div>
    `);

    const pointing = await root.evaluate((container) => {
      const style = getComputedStyle(container.querySelector("button")!, "::after");
      // The chevron is the corner of its two bordered sides.
      const cornerX = parseFloat(style.borderRightWidth) > 0 ? 1 : -1;
      const corner = new DOMMatrix(style.transform).transformPoint({ x: cornerX, y: -1 });
      return { x: Math.sign(Math.round(corner.x * 100)), y: Math.round(corner.y * 100) };
    });

    expect(pointing).toEqual({ x, y: 0 });
  });
}
