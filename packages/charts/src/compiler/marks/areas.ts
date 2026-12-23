import { areaHitShape } from "../../hit-index";
import { curveWindow, pixelEnvelope } from "../../paths";
import type { ResolvedScale } from "../../scales";
import type { PlotKey } from "../../model";
import type { HitRegion, SceneBrushRows, SceneMark } from "../../scene-model";
import {
  emptyCompiled,
  finiteOr,
  groupBySeries,
  mapped,
  markBase,
  omittedFromLogStack,
  pointSourceKeys,
  scaleBaseline,
  hitTitle,
  toCurve,
  type MappedAreaDatum,
  type PreparedMark,
} from "../shared";

export function compileAreas<Row>(
  mark: PreparedMark<Row>,
  scales: Readonly<Record<string, ResolvedScale>>,
  plotArea: { x: number; y: number; width: number; height: number },
  startOrder: number,
  brushable: boolean,
) {
  const xScale = scales[String(mark.props.xScale ?? "x")];
  const yScale = scales[String(mark.props.yScale ?? "y")];
  if (!xScale || !yScale) return emptyCompiled<Row>();
  const curve = toCurve(mark.props.curve);
  const marks: SceneMark<Row>[] = [];
  const hits: HitRegion<Row>[] = [];
  const visibleKeys = new Set<PlotKey>();
  const brushRows: SceneBrushRows[] = [];
  for (const data of groupBySeries(mark.data).values()) {
    const runs: MappedAreaDatum<Row>[][] = [];
    let run: MappedAreaDatum<Row>[] | undefined;
    for (const datum of data) {
      const x = mapped(xScale, datum.x, true);
      const top = datum.stack1 ?? datum.y;
      const y = mapped(yScale, top, true);
      // An explicit y2 is data, so a log scale omits a non-positive one.
      const bottom =
        datum.stack0 == null && datum.y2 != null
          ? datum.y2
          : scaleBaseline(yScale, datum.stack0 ?? finiteOr(mark.props.baseline, 0), top);
      const y0 = mapped(yScale, bottom, true);
      if (
        datum.defined === false ||
        omittedFromLogStack(yScale, datum) ||
        x == null ||
        y == null ||
        y0 == null
      ) {
        run = undefined;
        continue;
      }
      if (!run) {
        run = [];
        runs.push(run);
      }
      if (
        x >= plotArea.x &&
        x <= plotArea.x + plotArea.width &&
        Math.max(y, y0) >= plotArea.y &&
        Math.min(y, y0) <= plotArea.y + plotArea.height
      )
        visibleKeys.add(datum.key);
      run.push({
        point: { x, y, sourceIndex: datum.sourceIndex, key: datum.key },
        baseline: { x, y: y0, sourceIndex: datum.sourceIndex, key: datum.key },
        datum,
      });
    }
    // Thinned rows have no hit region, so the brush needs their columns.
    const brush = brushable
      ? {
          markOrdinal: mark.ordinal,
          order: startOrder + hits.length,
          radius: 0,
          keys: [] as PlotKey[],
          x: new Float64Array(data.length),
          y: new Float64Array(data.length),
          base: new Float64Array(data.length),
          series: [data[0]!.series],
          thinned: [] as { markId: string; start: number; end: number }[],
        }
      : null;
    if (brush) brushRows.push(Object.freeze(brush));
    for (const mappedData of runs) {
      mappedData.sort((left, right) => left.point.x - right.point.x);
      const start = brush?.keys.length ?? 0;
      if (brush) {
        for (const { point, baseline } of mappedData) {
          if (!visibleKeys.has(point.key)) continue;
          const row = brush.keys.push(point.key) - 1;
          brush.x[row] = point.x;
          brush.y[row] = point.y;
          brush.base[row] = baseline.y;
        }
      }
      const clippedData =
        curve === "linear"
          ? clipAreaDataToPlotX(mappedData, plotArea)
          : curveWindow(mappedData, plotArea, curve, (entry) => entry.point.x);
      if (clippedData.length === 0) continue;
      const sampledData = pixelEnvelope(
        clippedData,
        plotArea.width,
        (entry) => entry.point.x,
        (entry) => entry.point.y,
        (entry) => entry.baseline.y,
      );
      const observations = sampledData.filter((entry) => visibleKeys.has(entry.point.key));
      const first = observations.length ? observations[0]!.datum : undefined;
      const points = Object.freeze(sampledData.map(({ point }) => Object.freeze(point)));
      const sceneMark = Object.freeze({
        ...markBase(mark, first ?? sampledData[0]!.datum, "area", marks.length, scales),
        ...(!first && { row: null, sourceIndex: -1, channels: Object.freeze({}), title: "" }),
        kind: "area" as const,
        sourceKeys: pointSourceKeys(observations.map((entry) => entry.point)),
        opacity: Math.min(finiteOr(mark.props.opacity, 0.32), 1),
        points,
        baseline: Object.freeze(sampledData.map((entry) => Object.freeze(entry.baseline))),
        curve,
      });
      marks.push(sceneMark);
      if (brush && brush.keys.length - start > sceneMark.sourceKeys.length)
        brush.thinned.push({ markId: sceneMark.id, start, end: brush.keys.length });
      for (let index = 0; index < sampledData.length; index += 1) {
        const entry = sampledData[index]!;
        const point = entry.point;
        if (!visibleKeys.has(point.key)) continue;
        const datum = entry.datum;
        hits.push(
          Object.freeze({
            id: `${sceneMark.id}-hit-${index}`,
            shape: areaHitShape(sceneMark, index),
            row: datum.row,
            sourceIndex: point.sourceIndex,
            sourceKeys: datum.sourceKeys,
            key: point.key,
            mark: "area",
            markOrdinal: mark.ordinal,
            markId: sceneMark.id,
            title: hitTitle(datum),
            channels: datum.values,
            series: datum.series,
            order: startOrder + hits.length,
          }),
        );
      }
    }
  }
  return { marks, hits, visibleKeys: Object.freeze([...visibleKeys]), brushRows };
}

function clipAreaDataToPlotX<Row>(
  data: readonly MappedAreaDatum<Row>[],
  plotArea: { x: number; width: number },
): readonly MappedAreaDatum<Row>[] {
  if (data.length === 0) return Object.freeze([]);
  const left = plotArea.x;
  const right = plotArea.x + plotArea.width;
  if (data.length === 1) {
    return data[0]!.point.x >= left && data[0]!.point.x <= right
      ? Object.freeze([data[0]!])
      : Object.freeze([]);
  }
  const result: MappedAreaDatum<Row>[] = [];
  for (let index = 1; index < data.length; index += 1) {
    const start = data[index - 1]!;
    const end = data[index]!;
    if (end.point.x < left || start.point.x > right) continue;
    const clippedStart =
      start.point.x < left ? interpolateAreaDatum(start, end, left, start) : start;
    const clippedEnd = end.point.x > right ? interpolateAreaDatum(start, end, right, end) : end;
    pushUniqueAreaDatum(result, clippedStart);
    pushUniqueAreaDatum(result, clippedEnd);
  }
  return Object.freeze(result);
}

function interpolateAreaDatum<Row>(
  start: MappedAreaDatum<Row>,
  end: MappedAreaDatum<Row>,
  x: number,
  outside: MappedAreaDatum<Row>,
): MappedAreaDatum<Row> {
  if (x === start.point.x) return start;
  if (x === end.point.x) return end;
  const amount =
    end.point.x === start.point.x ? 0 : (x - start.point.x) / (end.point.x - start.point.x);
  return Object.freeze({
    point: Object.freeze({
      x,
      y: start.point.y + (end.point.y - start.point.y) * amount,
      sourceIndex: outside.point.sourceIndex,
      key: outside.point.key,
    }),
    baseline: Object.freeze({
      x,
      y: start.baseline.y + (end.baseline.y - start.baseline.y) * amount,
      sourceIndex: outside.baseline.sourceIndex,
      key: outside.baseline.key,
    }),
    datum: outside.datum,
  });
}

function pushUniqueAreaDatum<Row>(
  result: MappedAreaDatum<Row>[],
  entry: MappedAreaDatum<Row>,
): void {
  const previous = result[result.length - 1];
  if (
    !previous ||
    previous.point.x !== entry.point.x ||
    previous.point.y !== entry.point.y ||
    previous.baseline.y !== entry.baseline.y
  ) {
    result.push(entry);
  }
}
