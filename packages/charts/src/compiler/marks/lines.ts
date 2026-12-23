import { lineHitShape } from "../../hit-index";
import { curveWindow, downsamplePixelEnvelope } from "../../paths";
import type { ResolvedScale } from "../../scales";
import type { PlotKey } from "../../model";
import type { HitRegion, SceneBrushRows, SceneMark, ScenePoint } from "../../scene-model";
import {
  SERIES_LINE_DASHES,
  emptyCompiled,
  finiteOr,
  groupBySeries,
  mapped,
  markBase,
  pointInPlot,
  pointSourceKeys,
  resolveDash,
  hitTitle,
  toCurve,
  type PreparedDatum,
  type PreparedMark,
} from "../shared";

export function compileLines<Row>(
  mark: PreparedMark<Row>,
  scales: Readonly<Record<string, ResolvedScale>>,
  plotArea: { x: number; y: number; width: number; height: number },
  startOrder: number,
  brushable: boolean,
) {
  const xScale = scales[String(mark.props.xScale ?? "x")];
  const yScale = scales[String(mark.props.yScale ?? "y")];
  if (!xScale || !yScale) return emptyCompiled<Row>();
  const groups = groupBySeries(mark.data);
  const curve = toCurve(mark.props.curve);
  const marks: SceneMark<Row>[] = [];
  const hits: HitRegion<Row>[] = [];
  const visibleKeys: PlotKey[] = [];
  const brushRows: SceneBrushRows[] = [];
  let groupIndex = 0;
  for (const data of groups.values()) {
    const seriesIndex = groupIndex;
    groupIndex += 1;
    const dataByKey = new Map<PlotKey, PreparedDatum<Row>>();
    const rawSegments: ScenePoint[][] = [];
    let currentSegment: ScenePoint[] = [];
    const closeSegment = () => {
      if (currentSegment.length > 0) rawSegments.push(currentSegment);
      currentSegment = [];
    };
    for (const datum of data) {
      if (datum.defined === false) {
        closeSegment();
        continue;
      }
      const x = mapped(xScale, datum.x, true);
      const y = mapped(yScale, datum.y, true);
      if (x == null || y == null) {
        closeSegment();
        continue;
      }
      if (pointInPlot(x, y, plotArea)) {
        dataByKey.set(datum.key, datum);
        visibleKeys.push(datum.key);
      }
      currentSegment.push({
        x,
        y,
        sourceIndex: datum.sourceIndex,
        key: datum.key,
      });
    }
    closeSegment();
    const segments = Object.freeze(
      rawSegments
        .map((segment) => {
          segment.sort((left, right) => left.x - right.x);
          const clipped =
            curve === "linear"
              ? clipPointsToPlotX(segment, plotArea)
              : curveWindow(segment, plotArea, curve, (point) => point.x);
          return downsamplePixelEnvelope(clipped, plotArea.width);
        })
        .filter((segment) => segment.length > 0),
    );
    const points = Object.freeze(segments.flat());
    if (points.length === 0) continue;
    const observations = points.filter((point) => dataByKey.has(point.key));
    const first = observations.length ? dataByKey.get(observations[0]!.key) : undefined;
    const base = markBase(mark, first ?? data[0]!, "line", marks.length, scales);
    const sceneMark = Object.freeze({
      ...base,
      ...(!first && { row: null, sourceIndex: -1, channels: Object.freeze({}), title: "" }),
      kind: "line" as const,
      sourceKeys: pointSourceKeys(observations),
      fill: "none",
      segments,
      points,
      curve,
      strokeWidth: Math.max(0.5, finiteOr(mark.props.strokeWidth, 2)),
      dash:
        mark.props.dash === undefined && groups.size > 1
          ? SERIES_LINE_DASHES[seriesIndex % SERIES_LINE_DASHES.length]!
          : resolveDash(mark.props.dash, "Line"),
    });
    marks.push(sceneMark);
    // Thinned rows have no hit region, so the brush needs their positions.
    if (brushable) {
      const x = new Float64Array(data.length);
      const y = new Float64Array(data.length);
      const keys: PlotKey[] = [];
      for (const segment of rawSegments) {
        for (const point of segment) {
          if (!pointInPlot(point.x, point.y, plotArea)) continue;
          x[keys.length] = point.x;
          y[keys.length] = point.y;
          keys.push(point.key);
        }
      }
      brushRows.push(
        Object.freeze({
          markOrdinal: mark.ordinal,
          order: startOrder + hits.length,
          radius: 0,
          keys,
          x,
          y,
          series: [data[0]!.series],
          ...(keys.length > sceneMark.sourceKeys.length && {
            thinned: [{ markId: sceneMark.id, start: 0, end: keys.length }],
          }),
        }),
      );
    }
    for (const segment of segments) {
      for (let pointIndex = 0; pointIndex < segment.length; pointIndex += 1) {
        const point = segment[pointIndex]!;
        const datum = dataByKey.get(point.key);
        if (!datum) continue;
        hits.push(
          Object.freeze({
            id: `${sceneMark.id}-hit-${hits.length}`,
            shape: lineHitShape(segment, pointIndex, sceneMark.curve, sceneMark.strokeWidth),
            row: datum.row,
            sourceIndex: datum.sourceIndex,
            sourceKeys: datum.sourceKeys,
            key: datum.key,
            mark: "line",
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
  return { marks, hits, visibleKeys: Object.freeze(visibleKeys), brushRows };
}

export function clipPointsToPlotX(
  points: readonly ScenePoint[],
  plotArea: { x: number; width: number },
): readonly ScenePoint[] {
  if (points.length === 0) return Object.freeze([]);
  const left = plotArea.x;
  const right = plotArea.x + plotArea.width;
  if (points.length === 1) {
    return points[0]!.x >= left && points[0]!.x <= right
      ? Object.freeze([points[0]!])
      : Object.freeze([]);
  }
  const result: ScenePoint[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]!;
    const end = points[index]!;
    if (end.x < left || start.x > right) continue;
    const clippedStart = start.x < left ? interpolateScenePoint(start, end, left, start) : start;
    const clippedEnd = end.x > right ? interpolateScenePoint(start, end, right, end) : end;
    pushUniqueScenePoint(result, clippedStart);
    pushUniqueScenePoint(result, clippedEnd);
  }
  return Object.freeze(result);
}

function interpolateScenePoint(
  start: ScenePoint,
  end: ScenePoint,
  x: number,
  outside: ScenePoint,
): ScenePoint {
  if (x === start.x) return start;
  if (x === end.x) return end;
  const amount = end.x === start.x ? 0 : (x - start.x) / (end.x - start.x);
  // A clipped endpoint completes the path but is not an observation.
  return Object.freeze({
    x,
    y: start.y + (end.y - start.y) * amount,
    sourceIndex: outside.sourceIndex,
    key: outside.key,
  });
}

function pushUniqueScenePoint(result: ScenePoint[], point: ScenePoint): void {
  const previous = result[result.length - 1];
  if (!previous || previous.x !== point.x || previous.y !== point.y) result.push(point);
}
