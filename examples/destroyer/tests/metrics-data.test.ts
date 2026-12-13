import { expect, it } from "vite-plus/test";
import { reliabilityDomain } from "../src/features/metrics/metrics-data";

it.each([[96.43], [100, 100], [99.9, 0, 99.99], [100, 86, 97]])(
  "keeps every observed daily success rate inside a non-empty percentage scale (%s)",
  (...rates) => {
    const rows = rates.map((successRate, i) => ({
      id: String(i),
      observedAt: new Date(Date.UTC(2026, 0, i + 1)),
      successRate,
      description: "",
    }));
    const [low, high] = reliabilityDomain(rows);
    expect(low).toBeGreaterThanOrEqual(0);
    expect(low).toBeLessThan(high);
    expect(high).toBe(100);
    for (const rate of rates) expect(rate).toBeGreaterThanOrEqual(low);
  },
);
