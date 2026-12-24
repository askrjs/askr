import { describe, expect, it } from "vite-plus/test";

import { arcPath, downsamplePixelEnvelope, segmentedLinePath } from "../src/paths";

describe("mark paths", () => {
  it("should emit a fresh move command given each defined line segment", () => {
    const path = segmentedLinePath(
      [
        [
          { x: 0, y: 1 },
          { x: 10, y: 2 },
        ],
        [
          { x: 30, y: 4 },
          { x: 40, y: 5 },
        ],
      ],
      "linear",
    );

    expect(path).toBe("M0,1L10,2M30,4L40,5");
    expect(path.match(/M/g)).toHaveLength(2);
  });

  it("should round annular sector corners without changing the requested winding", () => {
    const rounded = arcPath({
      cx: 50,
      cy: 50,
      innerRadius: 20,
      outerRadius: 40,
      startAngle: 0,
      endAngle: -Math.PI / 2,
      cornerRadius: 6,
    });
    const sharp = arcPath({
      cx: 50,
      cy: 50,
      innerRadius: 20,
      outerRadius: 40,
      startAngle: 0,
      endAngle: -Math.PI / 2,
      cornerRadius: 0,
    });

    expect(rounded).toContain("Q");
    expect(rounded).toContain(" 0 0 ");
    expect(rounded).not.toContain("NaN");
    expect(rounded).not.toBe(sharp);
    expect(sharp).not.toContain("Q");
  });

  it.each([
    ["pie", 0, 0, Math.PI * 2],
    ["donut", 20, 0, Math.PI * 2],
    ["counterclockwise donut", 20, 1, 1 - Math.PI * 2],
    ["nearly full pie", 0, 0, Math.PI * 2 - 1e-5],
  ])("should not collapse the arc commands of a %s", (_, innerRadius, startAngle, endAngle) => {
    const path = arcPath({ cx: 300, cy: 160, innerRadius, outerRadius: 133, startAngle, endAngle });

    // An SVG arc command whose endpoints coincide draws nothing.
    let current = "";
    const arcs: number[] = [];
    for (const [, command, values] of path.matchAll(/([MLA])([^MLAZ]+)/g)) {
      const end = values!.trim().split(" ").pop()!;
      if (command === "A") {
        const [fromX, fromY] = current.split(",").map(Number);
        const [toX, toY] = end.split(",").map(Number);
        arcs.push(Math.hypot(toX! - fromX!, toY! - fromY!));
      }
      current = end;
    }
    expect(arcs).toHaveLength(innerRadius > 0 ? 4 : 2);
    for (const chord of arcs) expect(chord).toBeGreaterThan(innerRadius > 0 ? 30 : 200);
  });

  it.each([
    ["disc", 0, Math.PI * 2, 1],
    ["ring", 20, Math.PI * 2, 2],
    ["nearly full ring", 20, Math.PI * 2 - 1e-5, 2],
  ])("should outline a full %s without a radial edge", (_, innerRadius, endAngle, outlines) => {
    const path = arcPath({
      cx: 300,
      cy: 160,
      innerRadius,
      outerRadius: 133,
      startAngle: 0,
      endAngle,
    });

    expect(path).not.toContain("L");
    expect(path.match(/M[^MZ]+Z/g)).toHaveLength(outlines);
  });

  it("should keep the radial edges of an arc with a gap", () => {
    const options = { cx: 0, cy: 0, innerRadius: 20, outerRadius: 40, startAngle: 0 };

    expect(arcPath({ ...options, endAngle: Math.PI * 2 - 0.01 })).toContain("L");
  });

  it("should clamp oversized corners given a narrow pie sector", () => {
    const path = arcPath({
      cx: 0,
      cy: 0,
      innerRadius: 0,
      outerRadius: 20,
      startAngle: 0,
      endAngle: 0.04,
      cornerRadius: 100,
    });

    expect(path).toContain("Q");
    expect(path).not.toContain("NaN");
    expect(path.endsWith("Z")).toBe(true);
  });

  it("should preserve source order while retaining extrema given dense pixel buckets", () => {
    const points = [
      { id: "first", x: 0.1, y: 5 },
      { id: "maximum", x: 0.2, y: 10 },
      { id: "minimum", x: 0.3, y: 0 },
      { id: "last", x: 0.4, y: 6 },
      { id: "next", x: 1.1, y: 4 },
    ];

    expect(downsamplePixelEnvelope(points, 1).map(({ id }) => id)).toEqual([
      "first",
      "maximum",
      "minimum",
      "last",
      "next",
    ]);
  });
});
