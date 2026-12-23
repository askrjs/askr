import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

/** Contrast between the tooltip's computed text and background colours. */
async function tooltipContrast(page: Page, tokens: Record<string, string>, theme?: string) {
  return page.evaluate(
    ([declarations, name]) => {
      const html = document.documentElement;
      html.removeAttribute("style");
      if (name) html.setAttribute("data-theme", name);
      else html.removeAttribute("data-theme");
      for (const [token, value] of Object.entries(declarations as Record<string, string>))
        html.style.setProperty(token, value);
      const h = window.charts;
      const root = h.mount(() => h.components.InteractivePlot(), { width: "320px" });
      const tooltip = h.required<HTMLElement>(root, '[role="tooltip"]');
      const style = getComputedStyle(tooltip);
      const context = document.createElement("canvas").getContext("2d")!;
      const luminance = (colour: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((channel) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const [low, high] = [luminance(style.color), luminance(style.backgroundColor)].sort(
        (a, b) => a - b,
      );
      h.cleanupApp(root);
      root.remove();
      return (high! + 0.05) / (low! + 0.05);
    },
    [tokens, theme ?? null] as const,
  );
}

test("should keep tooltip text readable with and without theme tokens", async ({ page }) => {
  // Without a theme, the built-in fallbacks apply.
  expect(await tooltipContrast(page, {})).toBeGreaterThanOrEqual(4.5);
  expect(await tooltipContrast(page, {}, "dark")).toBeGreaterThanOrEqual(4.5);

  // Askr themes define a surface for popovers, its text colour, and the text
  // colour for primary fills, which is close to the popover surface.
  const light = {
    "--ak-color-popover": "oklch(0.94 0 0)",
    "--ak-color-popover-ink": "oklch(0.145 0 0)",
    "--ak-color-text-inverse": "oklch(0.985 0 0)",
  };
  const dark = {
    "--ak-color-popover": "oklch(0.269 0 0)",
    "--ak-color-popover-ink": "oklch(0.985 0 0)",
    "--ak-color-text-inverse": "oklch(0.205 0 0)",
  };
  expect(await tooltipContrast(page, light)).toBeGreaterThanOrEqual(4.5);
  expect(await tooltipContrast(page, dark, "dark")).toBeGreaterThanOrEqual(4.5);
});

test("should keep tooltip text readable for themes without a popover text colour", async ({
  page,
}) => {
  const themes: Record<string, string>[] = [
    { "--ak-color-popover": "#ffffff", "--ak-color-text-inverse": "#18181b" },
    { "--ak-color-popover": "#202024", "--ak-color-text-inverse": "#ffffff" },
    { "--ak-color-popover": "oklch(0.94 0 0)", "--ak-color-text": "#18181b" },
    // Text colours alone leave the built-in dark tooltip in place.
    { "--ak-color-text": "#18181b", "--ak-color-text-inverse": "#ffffff" },
  ];
  for (const tokens of themes)
    expect(await tooltipContrast(page, tokens), JSON.stringify(tokens)).toBeGreaterThanOrEqual(4.5);
});

test("should keep tooltip text readable in browsers without relative colours", async ({ page }) => {
  await page.evaluate(() => {
    // Such a browser skips a matching `@supports` block, and cannot use the value anywhere else.
    const disable = (rules: CSSRuleList) => {
      for (const rule of [...rules]) {
        if (rule instanceof CSSSupportsRule && rule.conditionText.includes("from")) {
          const container = rule.parentRule ?? rule.parentStyleSheet!;
          (container as CSSStyleSheet).deleteRule([...rules].indexOf(rule));
        } else if (rule instanceof CSSStyleRule) {
          for (const name of [...rule.style])
            if (/\(\s*from\s/.test(rule.style.getPropertyValue(name)))
              rule.style.setProperty(name, "unsupported");
        } else if ("cssRules" in rule) disable(rule.cssRules as CSSRuleList);
      }
    };
    for (const sheet of document.styleSheets) disable(sheet.cssRules);
  });
  expect(await tooltipContrast(page, {})).toBeGreaterThanOrEqual(4.5);
  expect(await tooltipContrast(page, {}, "dark")).toBeGreaterThanOrEqual(4.5);
  const theme = { "--ak-color-popover": "#ffffff", "--ak-color-text-inverse": "#18181b" };
  expect(await tooltipContrast(page, theme)).toBeGreaterThanOrEqual(4.5);
});

/** Exports one point painted with `paint`, and reports how the canvas draws that paint. */
async function exportPaint(page: Page, paint: string, background?: string) {
  return page.evaluate(
    async ([value, backdrop]) => {
      const h = window.charts;
      let api: { exportSvg(options?: { background?: string }): string } | undefined;
      const root = h.mount(() =>
        h.components.PaintExample({
          paint: value!,
          onApiChange: (next) => {
            if (next) api = next;
          },
        }),
      );
      root.style.color = "rgb(10, 20, 30)";
      await h.flushPaint();
      try {
        const svg = api!.exportSvg(backdrop == null ? undefined : { background: backdrop });
        const point = new DOMParser()
          .parseFromString(svg, "image/svg+xml")
          .querySelector('[data-mark="point"]')!;
        const canvas = h.required<HTMLCanvasElement>(root, '[data-slot="plot-canvas-marks"]');
        const context = document.createElement("canvas").getContext("2d")!;
        const rendered = (colour: string) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = colour;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data];
        };
        // Let the mounted canvas resolve `currentColor` as it does when drawing.
        const mounted = canvas.getContext("2d")!;
        mounted.save();
        mounted.fillStyle = value!;
        const drawn = String(mounted.fillStyle);
        mounted.restore();
        const fill = point.getAttribute("fill")!;
        return { svg, fill, exported: rendered(fill), expected: rendered(drawn), error: null };
      } catch (error) {
        return { svg: "", fill: "", exported: [], expected: [], error: String(error) };
      } finally {
        h.cleanupApp(root);
        root.remove();
      }
    },
    [paint, background ?? null] as const,
  );
}

test("should export every paint the canvas accepts as a CSS Color 3 colour", async ({ page }) => {
  const paints = [
    "oklch(0.6 0.2 250)",
    "oklch(0.985 0 0)",
    "oklab(0.6 0.1 -0.1 / 40%)",
    "lab(50% 40 59.5)",
    "color(display-p3 1 0 0)",
    "color-mix(in oklch, red 50%, blue)",
    "color-mix(in srgb, #2563eb 16%, transparent)",
    "red",
    "rebeccapurple",
    "currentColor",
    "rgb(0 0 0 / 50%)",
    "#12345678",
    "hsl(120deg 50% 50% / 0.5)",
  ];
  for (const paint of paints) {
    const result = await exportPaint(page, paint);
    expect(result.error, paint).toBeNull();
    expect(result.fill, paint).toMatch(
      /^(?:#[\da-f]{6}|rgba\(\d{1,3}, \d{1,3}, \d{1,3}, [\d.]+\))$/,
    );
    expect(result.svg, paint).not.toMatch(/okl|lab\(|lch\(|color\(|color-mix|currentcolor/i);
    for (const [index, channel] of result.exported.entries())
      expect(Math.abs(channel - result.expected[index]!), paint).toBeLessThanOrEqual(3);
  }
});

test("should export a chart whose theme tokens use CSS Color 4", async ({ page }) => {
  await page.evaluate(() => {
    const style = document.documentElement.style;
    style.setProperty("--ak-color-surface", "oklch(0.985 0 0)");
    style.setProperty("--ak-color-text", "oklch(0.145 0 0)");
    style.setProperty("--ak-color-text-muted", "color-mix(in oklch, black 60%, white)");
    style.setProperty("--ak-color-chart-axis", "oklab(0.5 0 0 / 50%)");
  });
  const result = await exportPaint(page, "var(--ak-chart-series-1)");
  expect(result.error).toBeNull();
  expect(result.svg).not.toMatch(/okl|color-mix/i);
});

test("should refuse paint strings the canvas rejects", async ({ page }) => {
  for (const paint of [
    '#fff" onload="alert(1)',
    'red"/><script>alert(1)</script>',
    "url(#gradient)",
    "var(--missing)",
    "not-a-colour",
  ]) {
    const result = await exportPaint(page, "red", paint);
    expect(result.error, paint).toContain("SVG paint must be");
  }
});
