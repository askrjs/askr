import { arcPath } from "../../src/paths";
import { expect, test } from "./fixtures";

const circle = { cx: 100, cy: 100, outerRadius: 80, startAngle: -Math.PI / 2 };

for (const [name, innerRadius] of [
  ["disc", 0],
  ["ring", 40],
] as const) {
  test(`should stroke a full ${name} without a line across it`, async ({ page }) => {
    const path = arcPath({ ...circle, innerRadius, endAngle: circle.startAngle + Math.PI * 2 });

    const alpha = await page.evaluate((d) => {
      const context = document.createElement("canvas").getContext("2d")!;
      context.canvas.width = context.canvas.height = 200;
      context.lineWidth = 4;
      context.stroke(new Path2D(d));
      const at = (y: number) => context.getImageData(100, y, 1, 1).data[3];
      // On the seam between the radii, then on the outer outline.
      return [at(40), at(20)];
    }, path);

    expect(alpha).toEqual([0, 255]);
  });
}
