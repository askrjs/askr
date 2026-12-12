import { describe, expect, it } from "vite-plus/test";
import * as api from "../src/index";

describe("package surface", () => {
  it("should expose only the function-first telemetry factory at runtime", () => {
    expect(Object.keys(api).sort()).toEqual(["createTelemetry"]);
  });
});
