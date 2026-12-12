import { describe, expect, it } from "vite-plus/test";

import * as publicApi from "../src";

describe("cross-package contract audit", () => {
  it("should construct every standalone aggregate expression with its public kind", () => {
    expect(publicApi.group("series").kind).toBe("group");
    expect(publicApi.mean("value").kind).toBe("mean");
    expect(publicApi.movingWindow("value", { window: 3, operation: "sum" }).kind).toBe(
      "moving-window",
    );
    expect(publicApi.normalize("value").kind).toBe("normalize");
    expect(publicApi.regression("value", { x: "time" }).kind).toBe("regression");
  });
});
