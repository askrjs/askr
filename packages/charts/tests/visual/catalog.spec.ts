import { sales } from "../../examples/launch-data";
import { expect, test } from "../browser/fixtures";

const cases = [
  { theme: "light", width: 360, palette: "default" },
  { theme: "light", width: 520, palette: "default" },
  { theme: "light", width: 720, palette: "default" },
  { theme: "light", width: 1120, palette: "default" },
  { theme: "dark", width: 360, palette: "dark" },
  { theme: "dark", width: 520, palette: "dark" },
  { theme: "dark", width: 720, palette: "dark" },
  { theme: "dark", width: 1120, palette: "dark" },
] as const;

test.describe("visual catalog", () => {
  test.afterEach(async ({ page }) => {
    await page.evaluate(() => {
      document.querySelector('[data-slot="visual-catalog"]')?.parentElement?.remove();
    });
  });

  test("compares the active day by keyboard and drops hidden groups from the comparison", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(async () => {
      const h = window.charts;
      h.mount(() => h.components.VisualCatalog(), { width: "800px" });
      await h.flushPaint();
    });
    const grouped = page
      .locator('[data-slot="plot-root"]')
      .filter({ has: page.getByRole("button", { name: "Web", exact: true }) });
    const graphic = grouped.locator('[data-slot="plot-graphic"]');
    const values = grouped.locator('[data-slot="plot-tooltip-values"] dd');
    const day = sales[0]!;
    const mobile = String(day.iOS + day.Android);
    await graphic.press("ArrowRight");
    await expect(values).toHaveText([String(day.Web), mobile]);
    await graphic.press("ArrowRight");
    await expect(values).toHaveText([mobile, String(day.Web)]);
    await grouped.getByRole("button", { name: "Web", exact: true }).click();
    await graphic.press("ArrowRight");
    await expect(values).toHaveText([mobile]);
  });

  for (const { theme, width, palette } of cases) {
    test(`should render ${theme} ${width}px`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addStyleTag({ url: "/visual/visual.css" });
      await page.setViewportSize({ width: width + 32, height: 900 });
      await page.evaluate(
        ({ theme, width, palette }) => {
          // Capture the final frame's actual text ink, including rotated titles.
          // This remains font/OS independent without accepting clipped or
          // overlapping labels as a new pixel baseline.
          type Bounds = { text: string; left: number; top: number; right: number; bottom: number };
          const labels = new WeakMap<HTMLCanvasElement, Bounds[]>();
          const prototype = CanvasRenderingContext2D.prototype;
          const clear = prototype.clearRect;
          const fill = prototype.fillText;
          prototype.clearRect = function (...args) {
            labels.delete(this.canvas);
            clear.apply(this, args);
          };
          prototype.fillText = function (text, x, y, maxWidth) {
            fill.call(this, text, x, y, maxWidth);
            const canvas = this.canvas;
            const ink = this.measureText(text);
            const matrix = this.getTransform();
            const start = matrix.transformPoint({
              x: x - ink.actualBoundingBoxLeft,
              y: y - ink.actualBoundingBoxAscent,
            });
            const end = matrix.transformPoint({
              x: x + ink.actualBoundingBoxRight,
              y: y + ink.actualBoundingBoxDescent,
            });
            const bounds = labels.get(canvas) ?? [];
            bounds.push({
              text,
              left: Math.min(start.x, end.x),
              right: Math.max(start.x, end.x),
              top: Math.min(start.y, end.y),
              bottom: Math.max(start.y, end.y),
            });
            labels.set(canvas, bounds);
          };
          Object.assign(window, {
            labelErrors: (canvas: HTMLCanvasElement) => {
              const bounds = labels.get(canvas) ?? [];
              const errors: string[] = [];
              for (const [i, box] of bounds.entries()) {
                if (
                  box.left < -1 ||
                  box.top < -1 ||
                  box.right > canvas.width + 1 ||
                  box.bottom > canvas.height + 1
                )
                  errors.push("Clipped " + box.text);
                for (const other of bounds.slice(0, i)) {
                  if (
                    box.left < other.right &&
                    box.right > other.left &&
                    box.top < other.bottom &&
                    box.bottom > other.top
                  )
                    errors.push("Overlap " + box.text + " / " + other.text);
                }
              }
              return { count: bounds.length, errors, labels: bounds.map((box) => box.text) };
            },
          });
          const root = document.createElement("div");
          root.dataset.visualCatalogRoot = `${theme}-${width}`;
          root.style.width = `${width}px`;
          root.style.margin = "0 auto";
          root.dataset.theme = theme;
          root.dataset.palette = palette;
          document.body.append(root);
          window.charts.createIsland({
            root,
            component: () => window.charts.components.VisualCatalog(),
          });
        },
        { theme, width, palette },
      );

      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });

      await expect(page.locator("[data-visual-case]")).toHaveCount(4);
      await expect(page.locator('[data-slot="plot-root"]')).toHaveCount(14);
      const roots = page.locator('[data-slot="plot-root"]');
      for (let index = 0; index < (await roots.count()); index += 1) {
        const root = roots.nth(index);
        await root.scrollIntoViewIfNeeded();
        const rendered = await root.evaluate((element) => {
          const frame = element.querySelector('[data-slot="plot-frame"]');
          const canvas = frame?.querySelector<HTMLCanvasElement>('[data-slot="plot-canvas-marks"]');
          const inspect = (
            window as unknown as {
              labelErrors: (c: HTMLCanvasElement) => {
                count: number;
                errors: string[];
                labels: string[];
              };
            }
          ).labelErrors;
          const chrome = frame!.querySelector<HTMLCanvasElement>(
            '[data-slot="plot-canvas-chrome"]',
          )!;
          return {
            overflow: element.scrollWidth - element.clientWidth,
            live: !!element.querySelector('[data-slot="plot-live-status"]'),
            axes: inspect(chrome),
            annotations: inspect(canvas!),
            meter: element.querySelector('[role="meter"]')?.getAttribute("aria-valuetext"),
            marks: Number(frame?.getAttribute("data-mark-count") ?? 0),
            paintedPixels: canvas ? window.charts.countPaintedPixels(canvas) : 0,
            theme: element.closest<HTMLElement>("[data-theme]")?.dataset.theme,
            textColor: getComputedStyle(element).getPropertyValue("--ak-chart-text").trim(),
            graphicLabel:
              element.querySelector('[data-slot="plot-graphic"]')?.getAttribute("aria-label") ?? "",
          };
        });
        expect(rendered.marks).toBeGreaterThan(0);
        expect(rendered.paintedPixels).toBeGreaterThan(0);
        expect(rendered.theme).toBe(theme);
        expect(rendered.textColor).not.toBe("");
        expect(rendered.textColor).toContain(theme === "dark" ? "#fafafa" : "#18181b");
        expect(rendered.graphicLabel.length).toBeGreaterThan(4);
        expect(rendered.overflow, rendered.graphicLabel).toBeLessThanOrEqual(1);
        expect(
          [...rendered.axes.errors, ...rendered.annotations.errors],
          rendered.graphicLabel,
        ).toEqual([]);
        if (rendered.meter) expect(rendered.annotations.labels).toContain(rendered.meter);
        if (rendered.live) expect(rendered.axes.count).toBeGreaterThan(3);
      }
    });
  }
});
