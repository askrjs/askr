import { describe, expect, test } from "vite-plus/test";
import { pageRegistry } from "../src/pages/_routes";
import { scenarioCatalog } from "./browser/scenario-catalog";

test("assigns every scenario to a registered product route", () => {
  const routes = new Set(pageRegistry.manifest.records.map(({ path }) => path));
  expect(scenarioCatalog.filter(({ route }) => !routes.has(route))).toEqual([]);
});
