import { expect, test } from "../browser/fixtures";

/** Every slot with a selected state in forced colors, with the attribute that selects it. */
const SELECTABLE: readonly [name: string, slot: string, selected: string][] = [
  ["tab", `data-slot="tab"`, `aria-current="page"`],
  ["tab class", `class="tab"`, `data-active="true"`],
  ["pill", `data-slot="pill"`, `aria-current="page"`],
  ["pill class", `class="pill"`, `data-active="true"`],
  ["nav item", `data-slot="nav-item"`, `aria-current="page"`],
  ["nav item class", `class="nav-item"`, `data-active="true"`],
  ["navbar item", `class="navbar-item"`, `aria-current="page"`],
  ["tabs trigger", `data-slot="tabs-trigger"`, `data-state="active"`],
  ["pagination link", `data-slot="pagination-link"`, `aria-current="page"`],
  ["calendar day", `data-slot="calendar-day"`, `data-selected="true"`],
  ["calendar range start", `data-slot="calendar-day"`, `data-range-start="true"`],
  ["calendar range middle", `data-slot="calendar-day"`, `data-range-middle="true"`],
  ["calendar range end", `data-slot="calendar-day"`, `data-range-end="true"`],
  ["select item", `data-slot="select-item"`, `data-state="checked"`],
  ["select item class", `class="select-item"`, `data-state="checked"`],
  ["command item", `data-slot="command-item"`, `aria-selected="true"`],
  ["switch", `data-slot="switch"`, `data-state="checked"`],
];

const control = (tag: string, attributes: string) =>
  `<${tag} ${attributes}><span>Item</span></${tag}>`;

/** The ways a component marks a control as disabled. */
const DISABLED: readonly [name: string, render: (attributes: string) => string][] = [
  ["disabled", (attributes) => control("button", `${attributes} disabled`)],
  ["aria-disabled", (attributes) => control("a href='#'", `${attributes} aria-disabled="true"`)],
  ["data-disabled", (attributes) => control("div", `${attributes} data-disabled="true"`)],
  ["empty data-disabled", (attributes) => control("div", `${attributes} data-disabled=""`)],
  [
    "a disabled fieldset",
    (attributes) => `<fieldset disabled>${control("button", attributes)}</fieldset>`,
  ],
  [
    "a disabled fieldset around a link",
    (attributes) => `<fieldset disabled>${control("a href='#'", attributes)}</fieldset>`,
  ],
];

for (const [name, slot, selected] of SELECTABLE) {
  test(`should keep a disabled ${name} recognisable in forced colors`, async ({
    markup,
    page,
    root,
  }) => {
    const variants = DISABLED.flatMap(([marker, render]) => [
      { marker, chosen: false, html: render(slot) },
      { marker, chosen: true, html: render(`${slot} ${selected}`) },
    ]);
    await markup(
      [control("button", slot), control("button", `${slot} ${selected}`)]
        .concat(variants.map((variant) => variant.html))
        .map((html) => `<div data-case>${html}</div>`)
        .join(""),
    );
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);

    const { gray, styles } = await root.evaluate((element) => {
      const probe = document.createElement("div");
      probe.style.color = "GrayText";
      element.append(probe);
      const gray = getComputedStyle(probe).color;
      const styles = [...element.querySelectorAll("[data-case]")].map((wrapper) => {
        const target = wrapper.querySelector("span")!.parentElement!;
        const style = getComputedStyle(target);
        return {
          color: style.color,
          text: getComputedStyle(target.firstElementChild!).color,
          background: style.backgroundColor,
          border: style.borderTopColor,
        };
      });
      return { gray, styles };
    });
    const [enabled, enabledSelected, ...disabled] = styles;

    for (const [index, { marker, chosen }] of variants.entries()) {
      const style = disabled[index]!;
      expect(style, marker).not.toEqual(enabled);
      expect(style, marker).not.toEqual(enabledSelected);
      expect(style.border, marker).toBe(gray);
      if (chosen) expect(style.background, marker).toBe(gray);
      else if (name !== "switch") expect(style.color, marker).toBe(gray);
      // A switch holds no text.
      if (name !== "switch") {
        // Label text is grey on the page, and contrasts with a grey selection fill.
        if (chosen) expect(style.text, marker).not.toBe(gray);
        else expect(style.text, marker).toBe(gray);
      }
      if (chosen) expect(style.background, marker).not.toBe(disabled[index - 1]!.background);
    }
  });
}
