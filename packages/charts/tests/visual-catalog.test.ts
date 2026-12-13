import { describe, expect, it } from "vite-plus/test";
import { demand, sales, traffic, launch, firstHour, aboveForecast } from "../examples/launch-data";
import {
  visualCatalog,
  visualPrimitiveCoverage,
  visualRecipeCoverage,
  visualScaleCoverage,
} from "../examples/catalog";

describe("visual catalog coverage", () => {
  it("should reconcile two-hour windows and sales by channel for every day in the comparison", () => {
    for (const { day, Web, iOS, Android } of sales) {
      const total = demand
        .filter((row) => row.day === day)
        .reduce((sum, row) => sum + row.orders, 0);
      expect(total).toBe(Web + iOS + Android);
    }
    const launchWindow = demand.find((row) => row.day === launch.day && row.time === "12:00")!;
    expect(firstHour).toBeLessThanOrEqual(launchWindow.orders);
    const above = traffic.filter((row) => row.orders > row.high);
    expect(above.map(({ minute }) => minute)).toEqual([35, 40]);
    expect(aboveForecast).toBe(15);
  });

  it("should cover every public primitive scale and documented recipe given package acceptance coverage", () => {
    const primitives = new Set(visualCatalog.flatMap((entry) => entry.primitives));
    const scales = new Set(visualCatalog.flatMap((entry) => entry.scales));
    const recipes = new Set(visualCatalog.flatMap((entry) => entry.recipes));

    expect([...primitives].sort()).toEqual([...visualPrimitiveCoverage].sort());
    expect([...scales].sort()).toEqual([...visualScaleCoverage].sort());
    expect([...recipes].sort()).toEqual([...visualRecipeCoverage].sort());
    expect(new Set(visualCatalog.map((entry) => entry.id)).size).toBe(visualCatalog.length);
  });
});
