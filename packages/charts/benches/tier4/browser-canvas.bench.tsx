import { describe, test } from "vite-plus/test";
import "../../src/styles.css";
import { createPlot } from "../../src";
import { renderPlotScene, defaultPlotTheme } from "../../src/render";
import { mountPlot, unmountPlot } from "../shared/browser";
import { compileLineScene, sourceRows100k, type BenchmarkRow } from "../shared/fixtures";

const runtimeGlobal = globalThis as unknown as {
  process?: { env?: Record<string, string | undefined> };
};
runtimeGlobal.process ??= {};
runtimeGlobal.process.env ??= {};
runtimeGlobal.process.env.NODE_ENV = "production";

const BenchmarkPlot = createPlot<BenchmarkRow>();
const scene = compileLineScene(sourceRows100k);
const canvas = document.createElement("canvas");
canvas.width = 800;
canvas.height = 400;
const context = canvas.getContext("2d");
if (!context) throw new Error("Chromium did not provide a Canvas 2D context.");

let measuredMountMilliseconds = 0;
let mountClockAtStart = true;
const mountOptions = {
  time: 0,
  iterations: 3,
  warmupTime: 0,
  warmupIterations: 1,
  // Tinybench calls `now` immediately before and after each task. Feed it the
  // explicit compile/paint duration so deterministic Askr teardown remains out
  // of the acceptance sample while still running on every iteration.
  now: () => {
    if (mountClockAtStart) {
      mountClockAtStart = false;
      return 0;
    }
    mountClockAtStart = true;
    return measuredMountMilliseconds;
  },
};
const paintOptions = { time: 750, iterations: 50, warmupTime: 150, warmupIterations: 10 };

function HundredThousandRowPlot() {
  return (
    <BenchmarkPlot.Root
      data={sourceRows100k}
      rowKey="id"
      label="100k request latency"
      width={800}
      height={400}
    >
      <BenchmarkPlot.Line x="time" y="value" stroke="series" />
      <BenchmarkPlot.Tooltip />
      <BenchmarkPlot.Crosshair axes="xy" />
      <BenchmarkPlot.Zoom axes="xy" />
    </BenchmarkPlot.Root>
  );
}

describe("tier4 Chromium Canvas 2D acceptance", () => {
  test("mount, compile, and paint a 100k line plot (<=250ms)", async ({ bench }) => {
    await bench("mount, compile, and paint a 100k line plot (<=250ms)", () => {
      const startedAt = performance.now();
      const root = mountPlot(<HundredThousandRowPlot />);
      try {
        const frame = root.querySelector<HTMLElement>('[data-slot="plot-frame"]');
        const base = root.querySelector<HTMLCanvasElement>('[data-slot="plot-canvas-marks"]');
        if (!frame || !base || frame.dataset.markCount !== "4" || base.width === 0) {
          throw new Error("The 100k plot did not complete its Canvas paint.");
        }
        measuredMountMilliseconds = performance.now() - startedAt;
      } finally {
        unmountPlot(root);
      }
    }).run(mountOptions);
  });

  test("warm real-canvas 100k scene repaint (p99 proxy <=16.7ms)", async ({ bench }) => {
    await bench("warm real-canvas 100k scene repaint (p99 proxy <=16.7ms)", () => {
      renderPlotScene(context, scene, defaultPlotTheme);
    }).run(paintOptions);
  });
});

describe("tier4 mounted scatter hit projection", () => {
  for (const [count, mode] of [
    [5000, "keyed"],
    [5001, "single"],
  ] as const) {
    const rows = sourceRows100k.slice(0, count);
    const name = "mount " + count + " points with tooltips and " + mode + " animation";
    test(name, async ({ bench }) => {
      await bench(name, () => {
        const start = performance.now();
        const root = mountPlot(
          <BenchmarkPlot.Root data={rows} rowKey="id" label="latency" width={800} height={400}>
            <BenchmarkPlot.Point x="time" y="value" r={2} />
            <BenchmarkPlot.Tooltip />
          </BenchmarkPlot.Root>,
        );
        measuredMountMilliseconds = performance.now() - start;
        try {
          const frame = root.querySelector<HTMLElement>('[data-slot="plot-frame"]');
          if (frame?.dataset.markCount !== String(count) || frame.dataset.animationMode !== mode) {
            throw new Error("Expected " + count + " scatter marks with " + mode + " animation.");
          }
        } finally {
          unmountPlot(root);
        }
      }).run({ ...mountOptions, iterations: 12, warmupIterations: 3 });
    });
  }
});
