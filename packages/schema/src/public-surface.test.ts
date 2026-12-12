import { describe, expect, it } from "vite-plus/test";
import * as publicApi from "./index";

describe("public surface", () => {
  it("should export only the executable schema vocabulary at runtime", () => {
    expect(Object.keys(publicApi)).toEqual(["schema"]);
  });
});
