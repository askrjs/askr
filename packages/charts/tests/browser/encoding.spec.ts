import { expect, test } from "./fixtures";
import { segmentedLinePath } from "../../src/paths";

test("paints isolated line observations without connecting across missing values", async ({
  page,
}) => {
  const path = segmentedLinePath([[{ x: 10, y: 10 }], [{ x: 50, y: 10 }]]);
  const [left, gap, right] = await page.evaluate((data) => {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    context.lineWidth = 4;
    context.lineCap = "round";
    context.stroke(new Path2D(data));
    const pixels = context.getImageData(0, 10, 60, 1).data;
    return [pixels[10 * 4 + 3], pixels[30 * 4 + 3], pixels[50 * 4 + 3]];
  }, path);
  expect(left).toBeGreaterThan(0);
  expect(gap).toBe(0);
  expect(right).toBeGreaterThan(0);
});
