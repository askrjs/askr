import { afterEach, describe, expect, it } from "vite-plus/test";
import { renderToStringSync } from "@askrjs/askr/ssr";
import { createLogo } from "../src/create-logo";
import { AppleLogo, GitHubLogo } from "../src";
import type { LogoNode } from "../src/types";
import { mount, unmount } from "./logos/test-utils";

describe("createLogo", () => {
  let container: HTMLElement | undefined;

  afterEach(() => {
    unmount(container);
  });

  it.each([
    { node: [["script", {}]] },
    { node: [["path", { onload: "alert(1)" }]] },
    { node: [["path", { href: "javascript:alert(1)" }]] },
    { node: [["path", { "xlink:href": "#paint" }]] },
    { node: [["path", { OnLoad: "alert(1)" }]] },
    { node: [["path", { "fill-rule": "evenodd" }]] },
    { node: [["path", { fill: "url(https://attacker.test/image.svg#paint)" }]] },
    { node: [["path", { stroke: " URL ( #paint )" }]] },
    { node: [["rect", { width: 24 }]] },
  ])("should reject executable SVG node definitions", ({ node }) => {
    expect(() => createLogo("HostileLogo", node as unknown as LogoNode)).toThrow(
      /HostileLogo.*(?:unsupported logo SVG|URL reference|must be a string)/i,
    );
  });

  it.each([null, [["path"]], [["path", null]], [["path", []]]])(
    "should identify the logo when rejecting malformed definitions",
    (node) => {
      expect(() => createLogo("BrokenBrandLogo", node as unknown as LogoNode)).toThrow(
        /BrokenBrandLogo/,
      );
    },
  );

  it("should accept every supported SVG tag and attribute", () => {
    const tags = ["circle", "ellipse", "line", "path", "polygon", "polyline", "rect"];
    const attributes = [
      "clipRule",
      "cx",
      "cy",
      "d",
      "fill",
      "fillRule",
      "height",
      "opacity",
      "points",
      "r",
      "rx",
      "ry",
      "stroke",
      "strokeWidth",
      "transform",
      "width",
      "x",
      "x1",
      "x2",
      "y",
      "y1",
      "y2",
    ];
    const node = tags.map((tag, index) => [
      tag,
      Object.fromEntries(attributes.map((attribute) => [attribute, String(index)])),
    ]);
    expect(() => createLogo("CompleteLogo", node as LogoNode)).not.toThrow();
  });

  it("should copy validated definitions before rendering", () => {
    const attrs: Record<string, string> = {
      d: "M0 0h24v24H0z",
      fill: "currentColor",
    };
    const SafeLogo = createLogo("SafeLogo", [["path", attrs]] as LogoNode);
    attrs.onload = "alert(1)";

    container = mount(<SafeLogo />);
    const path = container.querySelector("path");
    expect(path?.getAttribute("d")).toBe("M0 0h24v24H0z");
    expect(path?.getAttribute("onload")).toBeNull();
  });

  it("should render many instances without shared props or SVG children", () => {
    const ManyLogo = createLogo("ManyLogo", [["circle", { cx: "12", cy: "12", r: "10" }]]);
    container = mount(
      <div>
        {Array.from({ length: 100 }, (_, index) => (
          <ManyLogo title={`Brand ${index}`} data-instance={String(index)} />
        ))}
      </div>,
    );
    const logos = [...container.querySelectorAll("svg")];
    expect(logos).toHaveLength(100);
    expect(logos[0].getAttribute("data-instance")).toBe("0");
    expect(logos[99].getAttribute("data-instance")).toBe("99");
    expect(logos[0].querySelector("title")?.textContent).toBe("Brand 0");
    expect(logos[99].querySelector("title")?.textContent).toBe("Brand 99");
    expect(new Set(logos.map((logo) => logo.querySelector("circle"))).size).toBe(100);
  });

  it.each([
    ["ellipse", { cx: "12", cy: "12", rx: "8", ry: "5" }, "rx", "8"],
    ["line", { x1: "2", y1: "3", x2: "20", y2: "21" }, "x2", "20"],
    ["polyline", { points: "2,3 12,13 22,3" }, "points", "2,3 12,13 22,3"],
  ] as const)("should render %s geometry in the logo namespace", (tag, attrs, attr, value) => {
    const ShapeLogo = createLogo("ShapeLogo", [[tag, attrs]] as LogoNode);
    const html = renderToStringSync(() => <ShapeLogo />);
    expect(html).toContain(`<${tag}`);
    expect(html).toContain(`${attr}="${value}"`);
    container = mount(<ShapeLogo />);
    const shape = container.querySelector(tag)!;
    expect(shape.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(shape.getAttribute(attr)).toBe(value);
  });

  it("should preserve the SVG namespace and canonical shape attribute casing", () => {
    const ShapeLogo = createLogo("ShapeLogo", [
      [
        "path",
        {
          d: "M0 0h24v24H0z",
          fillRule: "evenodd",
          clipRule: "evenodd",
          strokeWidth: "2",
        },
      ],
    ]);
    container = mount(<ShapeLogo />);
    const path = container.querySelector("path")!;
    expect(path.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(path.getAttribute("fill-rule")).toBe("evenodd");
    expect(path.getAttribute("clip-rule")).toBe("evenodd");
    expect(path.getAttribute("stroke-width")).toBe("2");
    expect(path.hasAttribute("fillRule")).toBe(false);
  });
});

describe("logo color", () => {
  let container: HTMLElement | undefined;

  afterEach(() => {
    unmount(container);
  });

  const pathColor = () => getComputedStyle(container!.querySelector("path")!).color;

  it.each([
    ["GitHubLogo", GitHubLogo],
    ["AppleLogo", AppleLogo],
  ])("should paint %s in the color prop", (_name, Logo) => {
    container = mount(() => (
      <div style="color: rgb(0, 0, 255)">
        <Logo color="rgb(255, 0, 0)" />
      </div>
    ));
    expect(pathColor()).toBe("rgb(255, 0, 0)");
  });

  it.each([
    "red; position:fixed; background-image:url(https://attacker.test/a.png)",
    "red;",
    "red} path{fill:blue",
    "red /* ; */",
    "url(https://attacker.test/a.svg#p)",
    "u\\72l(https://attacker.test/a.svg#p)",
  ])("should write nothing for a color prop of %s", (color) => {
    const styles = (markup: ParentNode) =>
      [...markup.querySelectorAll("g")].map((group) => group.getAttribute("style"));
    container = mount(() => <GitHubLogo color={color} />);
    const server = document.createElement("div");
    server.innerHTML = renderToStringSync(() => <GitHubLogo color={color} />);

    expect(styles(container)).toEqual([]);
    expect(styles(server)).toEqual([]);
    for (const markup of [container!, server])
      expect(markup.querySelector("svg")!.getAttribute("stroke")).toBe("currentColor");
  });

  it("should follow the surrounding text color without a color prop", () => {
    container = mount(() => (
      <div style="color: rgb(0, 0, 255)">
        <GitHubLogo />
      </div>
    ));
    expect(pathColor()).toBe("rgb(0, 0, 255)");
  });
});
