import { isFiniteNumber } from "../../transforms";
import type { PlotKey } from "../../model";
import type { ResolvedScale } from "../../scales";
import type { HitRegion, SceneMark } from "../../scene-model";
import {
  SERIES_POINT_SHAPES,
  emptyCompiled,
  hitTitle,
  finiteOr,
  isConstant,
  mapped,
  markBase,
  pointInPlot,
  toPointShape,
  type PreparedMark,
} from "../shared";

export function compilePoints<Row>(
  mark: PreparedMark<Row>,
  scales: Readonly<Record<string, ResolvedScale>>,
  plotArea: { x: number; y: number; width: number; height: number },
  startOrder: number,
) {
  const xScale = scales[String(mark.props.xScale ?? "x")];
  const yScale = scales[String(mark.props.yScale ?? "y")];
  if (!xScale || !yScale) return emptyCompiled<Row>();
  const marks: SceneMark<Row>[] = [];
  const hits: HitRegion<Row>[] = [];
  // A shared pixel only represents points of the same series and appearance.
  // Keep variable-size bubbles, dual encodings and density via opacity intact.
  const dynamic = (channel: unknown) =>
    channel != null && !isConstant(channel) && !isFiniteNumber(channel);
  const coalesce =
    mark.data.length > 10_000 &&
    !dynamic(mark.props.r) &&
    !(dynamic(mark.props.fill) && dynamic(mark.props.stroke)) &&
    finiteOr(mark.props.opacity, 1) >= 1;
  const occupied = coalesce ? new Set<number>() : null;
  const visibleKeys: PlotKey[] | undefined = coalesce ? [] : undefined;
  const occupiedColumns = Math.max(1, Math.floor(plotArea.width) + 1);
  const series = new Map<string | null, number>();
  for (const datum of mark.data) {
    if (!series.has(datum.series)) series.set(datum.series, series.size);
  }
  const cycleShapes = mark.props.shape === undefined && series.size > 1;
  for (const datum of mark.data) {
    const x = mapped(xScale, datum.x, true);
    const y = mapped(yScale, datum.y, true);
    if (x == null || y == null || !pointInPlot(x, y, plotArea)) continue;
    const seriesIndex = series.get(datum.series)!;
    if (occupied) {
      visibleKeys!.push(datum.key);
      const pixel = Math.floor(x - plotArea.x) + Math.floor(y - plotArea.y) * occupiedColumns;
      const slot = pixel * series.size + seriesIndex;
      if (occupied.has(slot)) continue;
      occupied.add(slot);
    }
    const radius = Math.max(
      1,
      isFiniteNumber(datum.radius) ? datum.radius : finiteOr(mark.props.r, 3.5),
    );
    const sceneMark = Object.freeze({
      ...markBase(mark, datum, "point", marks.length, scales),
      kind: "point" as const,
      x,
      y,
      radius,
      shape: cycleShapes
        ? SERIES_POINT_SHAPES[seriesIndex % SERIES_POINT_SHAPES.length]!
        : toPointShape(mark.props.shape),
    });
    marks.push(sceneMark);
    hits.push(
      Object.freeze({
        id: `${sceneMark.id}-hit`,
        shape: Object.freeze({
          kind: "circle",
          x,
          y,
          radius: Math.max(5, radius),
        }),
        row: datum.row,
        sourceIndex: datum.sourceIndex,
        sourceKeys: datum.sourceKeys,
        key: datum.key,
        mark: "point",
        markOrdinal: mark.ordinal,
        markId: sceneMark.id,
        title: hitTitle(datum),
        channels: datum.values,
        series: datum.series,
        order: startOrder + hits.length,
      }),
    );
  }
  return { marks, hits, visibleKeys };
}
