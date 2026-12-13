import { expect, test } from "./fixtures";

for (const kind of ["iframe", "shadow"]) {
  test(`should keep the document theme independent of an embedded ${kind} root`, async ({
    render,
    run,
  }) => {
    await render("scopes", kind);
    try {
      expect(await run("choices")).toEqual(["light", "dark"]);
      await run("toggle", "main");
      expect(await run("choices")).toEqual(["dark", "dark"]);
      await run("toggle", "other");
      expect(await run("choices")).toEqual(["dark", "light"]);
    } finally {
      await run("dispose");
    }
  });
}

test("should apply generated dimensions inside a shadow tree", async ({ render, root, run }) => {
  await render("shadowStyles");
  try {
    expect(
      await root.locator('[data-slot="skeleton"]').evaluate((el) => {
        const { width, height } = el.getBoundingClientRect();
        return [width, height];
      }),
    ).toEqual([87, 28]);
  } finally {
    await run("dispose");
  }
});

test("should preserve class collections and style accessors alongside layout props", async ({
  render,
  root,
  run,
}) => {
  await render("layout");
  const components = root.locator("[data-slot]:not([id])");
  const read = () =>
    components.evaluateAll((nodes) =>
      nodes.map((node) => [
        node.classList.contains("base"),
        node.classList.contains("nested"),
        node.classList.contains("active"),
        node.classList.contains("unused"),
        getComputedStyle(node).color,
      ]),
    );
  expect(await read()).toEqual(Array(5).fill([true, true, false, false, "rgb(255, 0, 0)"]));
  await run("activate");
  expect(await read()).toEqual(Array(5).fill([true, true, true, false, "rgb(0, 0, 255)"]));
  await expect(root.locator("#object")).toHaveClass(/\bchosen\b/);
});

test("should preserve case-sensitive custom property names in both style forms", async ({
  render,
  root,
}) => {
  await render("layout");
  expect(
    await root
      .locator("#object,#string")
      .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color)),
  ).toEqual(["rgb(0, 128, 0)", "rgb(0, 128, 0)"]);
});
