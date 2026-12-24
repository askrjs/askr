import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

/** The series and surface colors a chart paints with, and its row gap. */
async function chartStyles(
  page: Page,
  { theme, scheme, tokens = {} }: { theme?: string; scheme?: string; tokens?: object } = {},
) {
  return page.evaluate(
    ([name, colorScheme, declarations]) => {
      const html = document.documentElement;
      if (name) html.setAttribute("data-theme", name);
      else html.removeAttribute("data-theme");
      html.style.colorScheme = colorScheme ?? "";
      for (const [token, value] of Object.entries(declarations as Record<string, string>))
        html.style.setProperty(token, value);
      const h = window.charts;
      const root = h.mount(() => h.components.InteractivePlot(), { width: "320px" });
      const plot = h.required<HTMLElement>(root, '[data-slot="plot-root"]');
      // A real color property shows what `light-dark()` comes to on this element.
      const used = (token: string) => {
        const probe = plot.appendChild(document.createElement("span"));
        probe.style.color = `var(${token})`;
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      const result = {
        series: used("--ak-chart-series-1"),
        surface: used("--ak-chart-surface"),
        gap: getComputedStyle(plot).rowGap,
      };
      h.cleanupApp(root);
      root.remove();
      return result;
    },
    [theme ?? null, scheme ?? null, tokens] as const,
  );
}

const light = { series: "rgb(37, 99, 235)", surface: "rgb(255, 255, 255)", gap: "12px" };
const dark = { series: "rgb(114, 172, 255)", surface: "rgb(24, 24, 27)", gap: "12px" };

test("should stay light on a light page when the system is dark", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await chartStyles(page)).toEqual(light);
  expect(await chartStyles(page, { scheme: "light" })).toEqual(light);
});

test("should follow the color scheme that the page declares", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await chartStyles(page, { scheme: "dark" })).toEqual(dark);
  expect(await chartStyles(page, { scheme: "light dark" })).toEqual(dark);
  expect(await chartStyles(page, { scheme: "dark", theme: "light" })).toEqual(light);
  expect(await chartStyles(page, { scheme: "light", theme: "dark" })).toEqual(dark);
  await page.emulateMedia({ colorScheme: "light" });
  expect(await chartStyles(page, { scheme: "light dark" })).toEqual(light);
});

test("should paint the canvas by the declared color scheme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const painted = (scheme: string) =>
    page.evaluate(async (colorScheme) => {
      document.documentElement.style.colorScheme = colorScheme;
      const h = window.charts;
      const root = h.mount(() => h.components.InteractivePlot(), { width: "320px" });
      const seen = () => {
        const channels = new Set<string>();
        for (const canvas of root.querySelectorAll("canvas")) {
          const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
          for (let index = 0; index < data.length; index += 4)
            if (data[index + 3] === 255)
              channels.add(`${data[index]},${data[index + 1]},${data[index + 2]}`);
        }
        return ["37,99,235", "114,172,255"].filter((color) => channels.has(color));
      };
      // The marks may take a while to appear on a slow machine.
      const deadline = performance.now() + 10_000;
      while (seen().length === 0 && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 50));
      const colors = seen();
      h.cleanupApp(root);
      root.remove();
      return colors;
    }, scheme);
  expect(await painted("normal")).toEqual(["37,99,235"]);
  expect(await painted("dark")).toEqual(["114,172,255"]);
});

test("should space the chart by the theme's scale", async ({ page }) => {
  expect((await chartStyles(page)).gap).toBe("12px");
  expect((await chartStyles(page, { tokens: { "--ak-space-md": "30px" } })).gap).toBe("30px");
});
