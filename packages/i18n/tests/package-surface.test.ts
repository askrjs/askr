import { describe, expect, it } from "vite-plus/test";
import * as api from "../src/index";

describe("package surface", () => {
  it("should expose only the application-owned service and semantic locale helpers", () => {
    expect(Object.keys(api).sort()).toEqual([
      "applyLocaleAttributes",
      "createI18n",
      "localeAttributes",
      "resolveTextDirection",
    ]);
  });
});
