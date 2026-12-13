import { expect, test } from "./fixtures";

test("should move inspection between pointer and keyboard without stale values or displaced focus", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const h = window.charts;
    let api!: { exportSvg: (options?: { includeOverlays?: boolean }) => string };
    const root = h.mount(
      () =>
        h.components.InteractivePlot({
          onApiChange: (next) => {
            if (next) api = next;
          },
        }),
      { width: "320px" },
    );
    const graphic = h.required<HTMLElement>(root, '[data-slot="plot-graphic"]');
    const canvas = h.required<HTMLCanvasElement>(root, '[data-slot="plot-canvas-overlay"]');
    const tooltip = h.required<HTMLElement>(root, '[role="tooltip"]');
    const values = () => [...tooltip.querySelectorAll("dd")].map((cell) => cell.textContent);
    const press = (key: string) =>
      graphic.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    const hover = () =>
      h.dispatchPointer(canvas, "pointermove", canvas.clientWidth - 30, 70, { pointerId: 1 });
    await h.flushPaint();
    await h.waitFor(() => !root.querySelector("[data-animation-running]"));
    const first = h.firstPoint(api.exportSvg());
    hover();
    await h.flushPaint();
    const before = values();
    graphic.focus();
    hover();
    press("ArrowRight");
    await h.flushPaint();
    const after = values();
    const svg = new DOMParser().parseFromString(
      api.exportSvg({ includeOverlays: true }),
      "image/svg+xml",
    );
    const focus = h.required(svg, "[data-plot-overlays] circle");
    const position = { x: Number(focus.getAttribute("cx")), y: Number(focus.getAttribute("cy")) };
    const bounds = tooltip.getBoundingClientRect();
    const frame = canvas.getBoundingClientRect();
    const inside =
      bounds.left >= frame.left &&
      bounds.right <= frame.right &&
      bounds.bottom <= frame.bottom &&
      bounds.top >= frame.top;
    hover();
    press("Escape");
    await h.flushPaint();
    const dismissed = tooltip.getAttribute("aria-hidden");
    press("ArrowLeft");
    const last = values();
    graphic.blur();
    const blurred = tooltip.getAttribute("aria-hidden");
    h.cleanupApp(root);
    root.remove();
    return { before, after, first, position, inside, dismissed, last, blurred };
  });

  expect(result.before).toEqual(["11"]);
  expect(result.after).toEqual(["4"]);
  expect(result.position).toEqual(result.first);
  expect(result.inside).toBe(true);
  expect(result.dismissed).toBe("true");
  expect(result.last).toEqual(["11"]);
  expect(result.blurred).toBe("true");
});

test("keeps the donut center clear while inspecting a slice", async ({ page }) => {
  const pixels = await page.evaluate(async () => {
    const h = window.charts;
    const root = h.mount(() => h.components.VisualMatrix(), { width: "720px" });
    await h.flushPaint();
    const chart = h.required<HTMLElement>(root, '[aria-label="Subsystem share"]');
    const overlay = h.required<HTMLCanvasElement>(chart, '[data-slot="plot-canvas-overlay"]');
    chart.focus();
    chart.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await h.flushPaint();
    const context = overlay.getContext("2d")!;
    const alpha = (offset: number) =>
      context.getImageData(overlay.width / 2 + offset * devicePixelRatio, overlay.height / 2, 1, 1)
        .data[3];
    const result = { hole: alpha(16), ring: alpha(76) };
    h.cleanupApp(root);
    root.remove();
    return result;
  });
  expect(pixels.hole).toBe(0);
  expect(pixels.ring).toBeGreaterThan(0);
});
