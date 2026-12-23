import type { ResolvedPair } from "./scenarios/contrast";

import { expect, test } from "./fixtures";

type RGBA = [number, number, number, number];
type RGB = [number, number, number];

const PAIRS: readonly [string, string, number][] = [
  ["--ak-color-text", "--ak-color-bg", 4.5],
  ["--ak-color-text", "--ak-color-surface", 4.5],
  ["--ak-color-text-muted", "--ak-color-bg", 4.5],
  ["--ak-color-text-muted", "--ak-color-surface", 4.5],
  // Pill tracks, input group addons, footers, menus and popovers put muted text on a tint.
  ["--ak-color-text-muted", "--ak-color-surface-muted", 4.5],
  ["--ak-color-text-muted", "--ak-color-surface-raised", 4.5],
  ["--ak-color-text-muted", "--ak-color-surface-overlay", 4.5],
  ["--ak-color-text-inverse", "--ak-color-primary", 4.5],
  ["--ak-color-success-ink", "--ak-color-success-soft", 4.5],
  ["--ak-color-warning-ink", "--ak-color-warning-soft", 4.5],
  ["--ak-color-danger-ink", "--ak-color-danger-soft", 4.5],
  ["--ak-color-info-ink", "--ak-color-info-soft", 4.5],
  ["--ak-color-primary-ink", "--ak-color-primary-soft", 4.5],
  ["--ak-color-link", "--ak-color-bg", 4.5],
  ["--ak-color-link", "--ak-color-surface", 4.5],
  // The ring sits behind a gap, so it is measured against surfaces, not the
  // primary fill. Presets set their own ring, so every theme must meet this.
  ["--ak-color-focus-ring", "--ak-color-bg", 3],
  ["--ak-color-focus-ring", "--ak-color-surface", 3],
  ["--ak-color-focus-ring", "--ak-color-surface-muted", 3],
  ["--ak-color-focus-ring", "--ak-color-surface-raised", 3],
  ["--ak-color-focus-ring", "--ak-color-surface-overlay", 3],
  ["--ak-color-focus-ring", "--ak-color-primary-soft", 3],
  ["--ak-color-focus-ring", "--ak-color-selected", 3],
];

const DEFAULT_THEME_PAIRS: readonly [string, string, number][] = [
  ["--ak-color-text-muted", "--ak-color-bg", 4.5],
  ["--ak-color-text-muted", "--ak-color-surface", 4.5],
  ["--ak-color-text-subtle", "--ak-color-surface", 4.5],
  ["--ak-color-border-strong", "--ak-color-surface", 3],
  ["--ak-color-warning", "--ak-color-surface", 3],
  ["--ak-color-info", "--ak-color-surface", 3],
  ["--ak-color-primary", "--ak-color-bg", 4.5],
  ["--ak-color-primary", "--ak-color-surface", 4.5],
  ["--ak-color-primary-ink", "--ak-color-primary-soft", 4.5],
  ["--ak-color-link", "--ak-color-bg", 4.5],
];

const THEMES = ["light", "dark", "ginger", "tabby", "tuxedo", "calico", "torty"] as const;

function parseComputedColor(value: string): RGBA {
  const rgb = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[/,]\s*([\d.]+))?/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4] ?? 1)];

  // Mixes in oklch can resolve as oklab, which is already rectangular.
  const oklab = value.match(
    /oklab\(\s*([\d.]+)\s+(-?[\d.e-]+)\s+(-?[\d.e-]+)(?:\s*\/\s*([\d.]+))?/i,
  );
  if (oklab) {
    const [, lightness, a, b, alpha] = oklab;
    return oklabToRgba(Number(lightness), Number(a), Number(b), Number(alpha ?? 1));
  }

  const oklch = value.match(
    /oklch\(\s*([+-]?(?:\d*\.?\d+))(%)?\s+([+-]?(?:\d*\.?\d+))(%)?\s+([+-]?(?:\d*\.?\d+))(?:deg)?(?:\s*[/]\s*([+-]?(?:\d*\.?\d+))(%)?)?/i,
  );
  if (!oklch) throw new Error(`Browser did not resolve color to a supported format: ${value}`);
  const lightness = Number(oklch[1]) / (oklch[2] ? 100 : 1);
  const chroma = Number(oklch[3]) / (oklch[4] ? 100 : 1);
  const hue = (Number(oklch[5]) * Math.PI) / 180;
  const alpha = oklch[6] === undefined ? 1 : Number(oklch[6]) / (oklch[7] ? 100 : 1);
  return oklabToRgba(lightness, chroma * Math.cos(hue), chroma * Math.sin(hue), alpha);
}

function oklabToRgba(lightness: number, a: number, b: number, alpha: number): RGBA {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const srgb = linear.map(
    (channel) =>
      255 * (channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055),
  );
  return [srgb[0]!, srgb[1]!, srgb[2]!, alpha];
}

function luminance([r, g, b]: RGB): number {
  const linear = [r, g, b].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function composite(color: RGBA, background: RGB): RGB {
  const alpha = color[3];
  return [
    color[0] * alpha + background[0] * (1 - alpha),
    color[1] * alpha + background[1] * (1 - alpha),
    color[2] * alpha + background[2] * (1 - alpha),
  ];
}

function contrast(foreground: RGBA, background: RGBA, page: RGB): number {
  const backgroundRgb = composite(background, page);
  const foregroundRgb = composite(foreground, backgroundRgb);
  const foregroundLuminance = luminance(foregroundRgb);
  const backgroundLuminance = luminance(backgroundRgb);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
}

test.describe("computed WCAG contrast", () => {
  test("nested preset popovers use their own readable surface under either mode", async ({
    render,
    root,
  }) => {
    await render("component-states#presetPopovers");
    const surfaces = await root.locator('[data-slot="popover-content"]').evaluateAll((nodes) =>
      nodes.map((node) => {
        const scope = node.closest("[data-theme]")!;
        const style = getComputedStyle(node);
        return {
          preset: scope.getAttribute("data-theme"),
          color: style.color,
          background: style.backgroundColor,
          page: getComputedStyle(scope).backgroundColor,
        };
      }),
    );
    expect(surfaces).toHaveLength(10);
    for (const surface of surfaces) {
      const [r, g, b] = parseComputedColor(surface.page);
      expect
        .soft(
          contrast(parseComputedColor(surface.color), parseComputedColor(surface.background), [
            r,
            g,
            b,
          ]),
          surface.preset!,
        )
        .toBeGreaterThanOrEqual(4.5);
    }
  });

  test("destructive dropdown items stay readable when hovered and focused", async ({
    markup,
    page,
    root,
  }) => {
    await markup(
      `<div data-slot="dropdown-content"><div data-slot="dropdown-item" data-variant="destructive" tabindex="0">Delete</div></div>`,
    );
    // Measure the settled colors, not a frame of the item's transition.
    await page.addStyleTag({ content: "[data-slot] { transition: none !important; }" });
    const item = root.locator('[data-slot="dropdown-item"]');
    const measure = () =>
      item.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          color: style.color,
          background: style.backgroundColor,
          surface: getComputedStyle(node.parentElement!).backgroundColor,
        };
      });
    const readable = async (state: string) => {
      const { color, background, surface } = await measure();
      const [r, g, b] = parseComputedColor(surface);
      expect
        .soft(contrast(parseComputedColor(color), parseComputedColor(background), [r, g, b]), state)
        .toBeGreaterThanOrEqual(4.5);
    };

    for (const theme of ["light", "dark"]) {
      await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme);
      await page.mouse.move(0, 0);
      await item.evaluate((node: HTMLElement) => node.blur());
      await readable(`${theme} rest`);
      await item.focus();
      await readable(`${theme} focus`);
      await item.evaluate((node: HTMLElement) => node.blur());
      await item.hover();
      await readable(`${theme} hover`);
      // Focus moved by a script after a pointer click matches :focus, not :focus-visible.
      await item.click();
      await page.mouse.move(0, 0);
      await item.evaluate((node: HTMLElement) => {
        node.blur();
        node.focus();
      });
      await expect(item).toBeFocused();
      await readable(`${theme} focus by script after a click`);
    }
  });

  for (const theme of THEMES) {
    test(`should keep ${theme} text and control colors readable`, async ({ render, run }) => {
      await render();

      const pairs =
        theme === "light" || theme === "dark" ? [...PAIRS, ...DEFAULT_THEME_PAIRS] : PAIRS;
      const resolved = await run<ResolvedPair[]>(
        "resolve",
        theme,
        pairs.map(([foregroundToken, backgroundToken]) => [foregroundToken, backgroundToken]),
      );

      for (const [index, [foregroundToken, backgroundToken, minimum]] of pairs.entries()) {
        // Playwright has no per-assertion message, so the pair the original
        // named in `expect(value, message)` becomes the enclosing step title.
        await test.step(`${theme}: ${foregroundToken} on ${backgroundToken}`, () => {
          const measured = resolved[index]!;
          const foregroundColor = parseComputedColor(measured.color);
          const backgroundColor = parseComputedColor(measured.backgroundColor);
          const pageColor = parseComputedColor(measured.pageColor);
          expect(
            contrast(foregroundColor, backgroundColor, [pageColor[0], pageColor[1], pageColor[2]]),
          ).toBeGreaterThanOrEqual(minimum);
        });
      }
    });
  }

  for (const theme of THEMES) {
    for (const backgroundToken of ["--ak-color-bg", "--ak-color-surface"]) {
      test(`should keep ${theme} subtle metadata readable on ${backgroundToken}`, async ({
        render,
        run,
      }) => {
        await render();
        const [measured] = await run<ResolvedPair[]>("resolve", theme, [
          ["--ak-color-text-subtle", backgroundToken],
        ]);
        const foregroundColor = parseComputedColor(measured!.color);
        const backgroundColor = parseComputedColor(measured!.backgroundColor);
        const pageColor = parseComputedColor(measured!.pageColor);
        expect(
          contrast(foregroundColor, backgroundColor, [pageColor[0], pageColor[1], pageColor[2]]),
        ).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
