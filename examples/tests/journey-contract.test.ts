import { describe, expect, it } from "vite-plus/test";
import { renderRouteRequestToString } from "@askrjs/askr/ssr";
import { pageRegistry as spaRegistry } from "../spa/src/application/routes.js";
import { pageRegistry as ssrRegistry } from "../ssr-only/src/application/routes.js";
import { pageRegistry as platformRegistry } from "../api-ssr/src/application/routes.js";
import ssrApp from "../ssr-only/src/server/entry-server.js";
import platformApp from "../api-ssr/src/server/entry-server.js";
import basicApi from "../api-only/src/api.js";

const basePaths = ["/", "/activity", "/*"];

describe("progressive example journey contract", () => {
  it("should retain base route paths and application vocabulary at every primary stage", async () => {
    for (const registry of [spaRegistry, ssrRegistry, platformRegistry]) {
      const paths = registry.manifest.records.map((record) => record.path);
      for (const path of basePaths) expect(paths).toContain(path);
    }

    const spa = await renderRouteRequestToString({
      url: "http://example.test/",
      registry: spaRegistry,
    });
    expect(spa.kind).toBe("render");
    if (spa.kind !== "render") throw new Error("SPA registry did not render.");
    expect(spa.html).toContain("Northstar Operations");
    expect(spa.html).toContain("Everything is running smoothly.");

    const final = await platformApp.fetch(new Request("http://example.test/"));
    expect(await final.text()).toContain("Everything is running smoothly.");
  });

  it("should render the same base SPA content through SSR before hydration", async () => {
    const spa = await renderRouteRequestToString({
      url: "http://example.test/",
      registry: spaRegistry,
    });
    if (spa.kind !== "render") throw new Error("SPA registry did not render.");
    const response = await ssrApp.fetch(new Request("http://example.test/"));
    const ssrHtml = await response.text();

    // The SSR app inlines the collected theme style registry; the bare SPA
    // string render does not. Compare the markup with that prelude normalized
    // out, and assert separately that SSR still ships the critical styles.
    const withoutStyleRegistry = (html: string) =>
      html.replace(/<style data-askr-style-registry="true">[\s\S]*?<\/style>/g, "");

    expect(withoutStyleRegistry(ssrHtml)).toBe(withoutStyleRegistry(spa.html));
    expect(ssrHtml).toContain('<style data-askr-style-registry="true">');
  });

  it("should keep API-only routes as a subset of the final platform API", () => {
    const basicPaths = Object.keys(basicApi.toOpenApiDocument().paths);
    const finalPaths = Object.keys(platformApp.toOpenApiDocument().paths);
    expect(basicPaths.every((path) => finalPaths.includes(path))).toBe(true);
    expect(finalPaths).toContain("/api/session");
    expect(finalPaths).toContain("/api/dashboard");
    expect(finalPaths).toContain("/api/policies/{id}");
    expect(finalPaths).not.toContain("/api/*");
  });
});
