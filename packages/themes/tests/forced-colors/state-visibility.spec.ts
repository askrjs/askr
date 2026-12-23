import { expect, test } from "../browser/fixtures";

/** Two renderings of one control that differ only in the state it reports. */
const STATES: readonly [name: string, one: string, other: string][] = [
  [
    "unchecked and checked switch",
    `<button data-slot="switch" data-state="unchecked"></button>`,
    `<button data-slot="switch" data-state="checked"></button>`,
  ],
  [
    "disabled unchecked and checked switch",
    `<button data-slot="switch" data-state="unchecked" disabled></button>`,
    `<button data-slot="switch" data-state="checked" disabled></button>`,
  ],
  [
    "progress values",
    `<div data-slot="progress" style="--ak-progress-percentage: 10%"><div data-slot="progress-indicator"></div></div>`,
    `<div data-slot="progress" style="--ak-progress-percentage: 90%"><div data-slot="progress-indicator"></div></div>`,
  ],
  [
    "progress circle values",
    `<div data-slot="progress-circle" style="--ak-progress-percentage: 10%"><div data-slot="progress-circle-indicator"></div></div>`,
    `<div data-slot="progress-circle" style="--ak-progress-percentage: 90%"><div data-slot="progress-circle-indicator"></div></div>`,
  ],
  [
    "slider values",
    `<div data-slot="slider" style="--ak-slider-percentage: 20%"><span data-slot="slider-track"><span data-slot="slider-range"></span></span></div>`,
    `<div data-slot="slider" style="--ak-slider-percentage: 80%"><span data-slot="slider-track"><span data-slot="slider-range"></span></span></div>`,
  ],
  ...(
    [
      ["tab", `data-slot="tab"`, `aria-current="page"`],
      ["pill", `data-slot="pill"`, `aria-current="page"`],
      ["nav item", `data-slot="nav-item"`, `aria-current="page"`],
      ["active nav item", `data-slot="nav-item"`, `data-active="true"`],
      ["navbar item", `class="navbar-item"`, `aria-current="page"`],
      ["tabs trigger", `data-slot="tabs-trigger"`, `data-state="active"`],
      ["pagination link", `data-slot="pagination-link"`, `aria-current="page"`],
      ["calendar day", `data-slot="calendar-day"`, `data-selected="true"`],
      ["calendar range start", `data-slot="calendar-day"`, `data-range-start="true"`],
      ["calendar range middle", `data-slot="calendar-day"`, `data-range-middle="true"`],
      ["select item", `data-slot="select-item"`, `data-state="checked"`],
      ["command item", `data-slot="command-item"`, `aria-selected="true"`],
    ] as const
  ).map(([name, slot, state]): [string, string, string] => [
    `inactive and active ${name}`,
    `<button ${slot}>Item</button>`,
    `<button ${slot} ${state}>Item</button>`,
  ]),
];

for (const [name, one, other] of STATES) {
  test(`should show the difference between ${name} in forced colors`, async ({
    markup,
    page,
    root,
  }) => {
    const shot = async (html: string) => {
      await markup(`<div id="state" style="inline-size: 12rem; padding: 1rem">${html}</div>`);
      return root.locator("#state").screenshot({ animations: "disabled" });
    };
    const fill = () =>
      root.locator("#state > *").evaluate((element) => getComputedStyle(element).backgroundColor);
    const first = await shot(one);
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    const second = await shot(other);

    // Count clearly different pixels; antialiasing alone can change a few bytes.
    const changed = await page.evaluate(
      async (images) => {
        const [a, b] = await Promise.all(
          images.map(async (data) => {
            const image = new Image();
            image.src = `data:image/png;base64,${data}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, image.width, image.height).data;
          }),
        );
        let count = 0;
        for (let i = 0; i < a!.length; i += 4)
          if ([0, 1, 2].some((channel) => Math.abs(a![i + channel]! - b![i + channel]!) > 64))
            count += 1;
        return count;
      },
      [first.toString("base64"), second.toString("base64")],
    );

    expect(changed).toBeGreaterThan(60);
    // Selection is a fill; a change of weight or corner shape alone is too faint.
    if (name.startsWith("inactive")) {
      const highlight = await root.evaluate((element) => {
        const probe = document.createElement("div");
        probe.style.color = "Highlight";
        element.append(probe);
        return getComputedStyle(probe).color;
      });
      expect(await fill()).toBe(highlight);
    }
  });
}
