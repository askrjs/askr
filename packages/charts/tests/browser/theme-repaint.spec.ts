import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

// A chart paints its theme into a canvas, so only its pixels show a theme change.
const RED = "255,0,0";
const LIME = "0,255,0";

/** Mounts one point painted with `paint`, with `css` in effect. */
async function mountPoint(page: Page, css: string, paint = "var(--ak-chart-series-1)") {
  await page.evaluate(
    ([rules, value]) => {
      const style = document.createElement("style");
      style.textContent = rules!;
      document.head.append(style);
      const h = window.charts;
      h.mount(() => h.components.PaintExample({ paint: value!, onApiChange: () => {} }));
    },
    [css, paint],
  );
  await expect.poll(() => markColour(page)).not.toBe("none");
}

/** The most common opaque colour of the marks. */
async function markColour(page: Page) {
  return page.evaluate(() => {
    const canvas = window.charts.required<HTMLCanvasElement>(
      document.body,
      '[data-slot="plot-canvas-marks"]',
    );
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    const seen = new Map<string, number>();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 255) continue;
      const colour = `${data[i]},${data[i + 1]},${data[i + 2]}`;
      seen.set(colour, (seen.get(colour) ?? 0) + 1);
    }
    return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "none";
  });
}

/**
 * A media change or a new stylesheet notifies no element. The chart picks it up
 * at the next write to an ancestor.
 */
async function writeToAncestor(page: Page) {
  await page.evaluate(() => document.body.style.setProperty("--unrelated", "1"));
}

const TOKEN = `:root { --ak-color-chart-series-1: rgb(255 0 0); }`;
const OTHER = `{ --ak-color-chart-series-1: rgb(0 255 0); }`;

test("should repaint when a class on an ancestor switches the theme", async ({ page }) => {
  await mountPoint(page, `${TOKEN} :root.night ${OTHER}`);
  expect(await markColour(page)).toBe(RED);

  await page.evaluate(() => document.documentElement.classList.add("night"));

  await expect.poll(() => markColour(page)).toBe(LIME);
});

test("should repaint when an attribute on an ancestor switches the theme", async ({ page }) => {
  await mountPoint(page, `${TOKEN} :root[data-theme="night"] ${OTHER}`);

  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "night"));

  await expect.poll(() => markColour(page)).toBe(LIME);
});

for (const [media, query] of [
  [{ colorScheme: "dark" }, "(prefers-color-scheme: dark)"],
  [{ forcedColors: "active" }, "(forced-colors: active)"],
] as const) {
  test(`should repaint a theme that follows ${query}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
    await mountPoint(page, `${TOKEN} @media ${query} { :root ${OTHER} }`);

    await page.emulateMedia(media);
    await writeToAncestor(page);

    await expect.poll(() => markColour(page)).toBe(LIME);
  });
}

// These paints keep their text when the colour scheme changes, so the theme
// reads the same. Only Chromium repaints them for an emulated scheme.
for (const [name, paint, expected] of [
  ["light-dark() paints", "light-dark(rgb(255 0 0), rgb(0 255 0))", LIME],
  ["system colours", "CanvasText", "255,255,255"],
] as const) {
  test(`should repaint ${name} for another colour scheme`, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium");
    await page.emulateMedia({ colorScheme: "light" });
    await mountPoint(page, `:root { color-scheme: light dark; }`, paint);

    await page.emulateMedia({ colorScheme: "dark" });
    await writeToAncestor(page);

    await expect.poll(() => markColour(page)).toBe(expected);
  });
}

test("should repaint for a stylesheet that arrives after mounting", async ({ page }) => {
  await mountPoint(page, TOKEN);

  await page.addStyleTag({ content: `:root ${OTHER}` });
  await writeToAncestor(page);

  await expect.poll(() => markColour(page)).toBe(LIME);
});

test("should redraw text when its web font arrives after mounting", async ({ page }) => {
  // An icon font that ships with Playwright: its glyphs are blank until it loads.
  const playwright = dirname(
    createRequire(import.meta.url).resolve("playwright-core/package.json"),
  );
  const assets = join(playwright, "lib/vite/recorder/assets");
  const font = readFileSync(join(assets, "codicon-DCmgc-ay.ttf")).toString("base64");

  await page.evaluate(async () => {
    document.documentElement.style.setProperty("--ak-chart-font-family", '"Late Face"');
    document.documentElement.style.setProperty("--ak-chart-font-size-small", "40px");
    const h = window.charts;
    h.mount(() => h.components.TextExample({ text: "\uea60\uea60\uea60" }));
    await h.flushFrames();
  });
  const pixels = () =>
    page.evaluate(() => {
      const canvas = window.charts.required<HTMLCanvasElement>(
        document.body,
        '[data-slot="plot-canvas-marks"]',
      );
      return canvas.toDataURL();
    });
  await page.waitForTimeout(300);
  const before = await pixels();

  await page.evaluate(async (data) => {
    const face = new FontFace("Late Face", `url(data:font/ttf;base64,${data})`);
    document.fonts.add(face);
    await face.load();
  }, font);

  await expect.poll(pixels).not.toBe(before);
});
