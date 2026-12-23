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
