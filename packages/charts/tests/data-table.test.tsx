import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createPlot, type PlotApi } from "../src";

interface Row {
  id: string;
  x: number;
  y: number;
  x2: string;
  y2: string;
  value: number;
}

const rows: readonly Row[] = [
  { id: "a", x: 1, y: 50, x2: "east", y2: "north", value: 7 },
  { id: "b", x: 2, y: 60, x2: "west", y2: "south", value: 9 },
];
const Plot = createPlot<Row>();

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("plot data table and exports", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    cleanupApp(container);
    container.remove();
    vi.restoreAllMocks();
  });

  async function show(marks: "point" | "line" | "two") {
    let api!: PlotApi<Row>;
    createIsland({
      root: container,
      component: () => (
        <Plot.Root
          data={rows}
          rowKey="id"
          label="Fields"
          onApiChange={(next) => {
            if (next) api = next;
          }}
        >
          {marks === "point" ? <Plot.Point x="x" y="y" /> : <Plot.Line x="x" y="value" />}
          {marks === "two" ? <Plot.Rule y="y" /> : null}
        </Plot.Root>
      ),
    });
    await flush();
    container.querySelector<HTMLButtonElement>('[data-slot="plot-data-toggle"]')!.click();
    await flush();
    const table = container.querySelector('[data-slot="plot-data-table"]')!;
    const headers = [...table.querySelectorAll("thead th")].map((cell) => cell.textContent!);
    const body = [...table.querySelectorAll("tbody tr")].map((row) =>
      Object.fromEntries([...row.children].map((cell, i) => [headers[i], cell.textContent])),
    );
    return { api, headers, body, table };
  }

  const asText = (row: Row) =>
    Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value)]));

  it("should link each toggle to its own data panel only while open", async () => {
    createIsland({
      root: container,
      component: () => (
        <div>
          {rows.map((row) => (
            <Plot.Root key={row.id} data={[row]} rowKey="id" label="Fields">
              <Plot.Point x="x" y="y" />
            </Plot.Root>
          ))}
        </div>
      ),
    });
    await flush();
    const [first, second] = container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="plot-data-toggle"]',
    );

    function expectClosed(button: HTMLButtonElement) {
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(button.hasAttribute("aria-controls")).toBe(false);
      expect(button.closest("section")!.querySelector("table")).toBeNull();
    }

    function expectOpen(button: HTMLButtonElement, row: Row) {
      expect(button.getAttribute("aria-expanded")).toBe("true");
      const panel = document.getElementById(button.getAttribute("aria-controls")!);
      expect(panel).toBe(button.closest("section")!.querySelector('[data-slot="plot-data-panel"]'));
      expect(panel!.querySelector("tbody th")!.textContent).toBe(row.id);
    }

    expectClosed(first);
    expectClosed(second);
    first.click();
    second.click();
    await flush();
    expectOpen(first, rows[0]);
    expectOpen(second, rows[1]);

    first.click();
    await flush();
    expectClosed(first);
    expectOpen(second, rows[1]);

    first.click();
    await flush();
    expectOpen(first, rows[0]);
  });

  it("should show each row field once when channels repeat the fields", async () => {
    const { headers, body, api, table } = await show("point");

    expect(headers).toEqual(["id", "x", "y", "x2", "y2", "value"]);
    expect(body).toEqual(rows.map(asText));
    expect(table.querySelector("caption")!.textContent).toBe("Fields transformed data");
    expect(table.querySelectorAll('thead th[scope="col"]')).toHaveLength(6);
    expect(table.querySelectorAll('tbody th[scope="row"]')).toHaveLength(2);
    expect(JSON.parse(api.exportData({ rows: "transformed", format: "json" }))).toEqual(rows);
    expect(api.exportData({ rows: "transformed" }).split("\r\n")).toEqual([
      "id,x,y,x2,y2,value",
      "a,1,50,east,north,7",
      "b,2,60,west,south,9",
    ]);
  });

  it("should give a channel its own column when it differs from the field it is named after", async () => {
    const { headers, body, api } = await show("line");

    expect(headers).toEqual(["id", "x", "y", "x2", "y2", "value", "y (plotted)"]);
    expect(body).toEqual(rows.map((row) => ({ ...asText(row), "y (plotted)": String(row.value) })));
    const expected = rows.map((row) => ({ ...row, "y (plotted)": row.value }));
    expect(JSON.parse(api.exportData({ rows: "transformed", format: "json" }))).toEqual(expected);
    expect(api.exportData({ rows: "transformed" }).split("\r\n")).toEqual([
      "id,x,y,x2,y2,value,y (plotted)",
      "a,1,50,east,north,7,7",
      "b,2,60,west,south,9,9",
    ]);
  });

  it("should keep an earlier mark's channel when a later mark does not set it", async () => {
    const { headers, body } = await show("two");

    // The rule supplies only `y`, which matches the row field again.
    expect(headers).toEqual(["id", "x", "y", "x2", "y2", "value"]);
    expect(body).toEqual(rows.map(asText));
  });
});
