import { describe, test } from "vite-plus/test";
import { projectHitRegions } from "../../src/hit-index";
import { compilePlotScene } from "../../src/compiler";
import {
  compileLineScene,
  compileMixedScene,
  mixedDescriptors,
  sourceRows10k,
  sourceRows100k,
} from "../shared/fixtures";
import { consume } from "../shared/sink";

const largeOptions = { time: 0, iterations: 3, warmupTime: 0, warmupIterations: 1 };
const regularOptions = { time: 500, iterations: 10, warmupTime: 100, warmupIterations: 3 };

describe("tier2 immutable scene compiler", () => {
  test("compile a 100k line scene (250ms first compile budget)", async ({ bench }) => {
    await bench("compile a 100k line scene (250ms first compile budget)", () => {
      consume(compileLineScene(sourceRows100k));
    }).run(largeOptions);
  });

  test("compile a 100k line scene into a warm x viewport", async ({ bench }) => {
    await bench("compile a 100k line scene into a warm x viewport", () => {
      consume(compileLineScene(sourceRows100k, { x: [90_000, 100_000] }));
    }).run(largeOptions);
  });

  test("compile a 10k mixed bar, line, and point scene", async ({ bench }) => {
    await bench("compile a 10k mixed bar, line, and point scene", () => {
      consume(
        compilePlotScene({
          rows: sourceRows10k,
          rowKey: "id",
          label: "Mixed operations plot",
          descriptors: mixedDescriptors,
          width: 800,
          height: 400,
          pixelRatio: 1,
        }),
      );
    }).run(regularOptions);
  });
});

describe("tier2 animated hit geometry", () => {
  const rows = sourceRows10k.slice(0, 5000);
  for (const [kind, scene] of [
    ["line", compileLineScene(rows)],
    ["mixed", compileMixedScene(rows)],
  ] as const) {
    const name = "project " + kind + " hits for 5,000 rows";
    test(name, async ({ bench }) => {
      const projected = projectHitRegions(scene.hits, scene.marks);
      if (!projected.length || projected.length !== scene.hits.length) {
        throw new Error("Expected every visible hit region to have projected geometry.");
      }
      await bench(name, () => {
        consume(projectHitRegions(scene.hits, scene.marks));
      }).run(regularOptions);
    });
  }
});
