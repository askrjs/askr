import { expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";

it("compiles a full layer beyond the engine's argument limit without losing hits", () => {
  let evaluations = 0;
  const rows = Array.from({ length: 150_000 }, (_, id) => ({ id, value: id % 100 }));
  const scene = compilePlotScene({
    rows,
    rowKey: "id",
    label: "Values",
    descriptors: [
      {
        kind: "Bar",
        props: {
          x: "id",
          y: "value",
          fill: (row: (typeof rows)[number]) => {
            evaluations++;
            return row.id % 2 ? "odd" : "even";
          },
        },
      },
    ],
    width: 640,
    height: 360,
  });
  expect(evaluations).toBe(rows.length);
  expect(scene.marks).toHaveLength(rows.length);
  expect(scene.hits).toHaveLength(rows.length);
  expect(scene.hits[rows.length - 1]?.key).toBe(rows.length - 1);
  expect(scene.visibleRowCount).toBe(rows.length);
});
