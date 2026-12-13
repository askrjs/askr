import { createHitIndex } from "../hit-index";
import type { PreparedDatum, PreparedMark } from "./shared";
import type { HitRegion } from "../scene-model";

type Box = { x: number; y: number; width: number; height: number };
export type PlaceLabel = (
  x: number,
  y: number,
  width: number,
  height: number,
  datum: PreparedDatum<unknown>,
  props: PreparedMark<unknown>["props"],
) => Box | null;

// Prefer a centered label above a value. Along an edge, shift it just enough
// to fit. Side and diagonal candidates stay on their own side of the anchor.
const directions = [
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, 0],
  [1, -1],
  [-1, -1],
  [1, 1],
  [-1, 1],
] as const;

function samePosition(left: unknown, right: unknown) {
  return left === right || (left instanceof Date && right instanceof Date && +left === +right);
}

export function createLabelLayout<Row>(
  area: Box,
  obstacles: readonly HitRegion<Row>[],
  layers: readonly PreparedMark<Row>[],
): PlaceLabel {
  const right = area.x + area.width - 2;
  const bottom = area.y + area.height - 2;
  const index = createHitIndex(obstacles, {
    width: area.x + area.width,
    height: area.y + area.height,
  });
  const placed: Box[] = [];
  const grouped = new Map(
    obstacles
      .filter((hit) => hit.mark === "bar" && hit.channels.group != null)
      .map((hit) => [hit.key, hit]),
  );
  return (x, y, width, height, datum, props) => {
    // A grouped bar is offset within the category. Follow its rendered slot
    // only when the label describes the same observation, series and scales.
    const bar = grouped.get(datum.key);
    const layer = bar && layers[bar.markOrdinal!]?.props;
    const horizontal = layer?.orientation === "horizontal";
    const attached =
      bar?.shape.kind === "rect" &&
      layer &&
      bar.series === datum.series &&
      (layer.xScale ?? "x") === (props.xScale ?? "x") &&
      (layer.yScale ?? "y") === (props.yScale ?? "y") &&
      samePosition(bar.channels.x, horizontal ? datum.y : datum.x) &&
      samePosition(bar.channels.y, horizontal ? datum.x : datum.y);
    if (attached) {
      if (horizontal) y = bar.shape.y + bar.shape.height / 2;
      else x = bar.shape.x + bar.shape.width / 2;
    }
    const gap = attached ? 2 : 3;
    for (const offset of attached ? [5] : [9, 17, 26]) {
      for (const [dx, dy] of directions) {
        if (attached && (horizontal ? dy : dx)) continue;
        const left =
          dx < 0
            ? x - offset - width
            : dx > 0
              ? x + offset
              : Math.max(area.x + 2, Math.min(x - width / 2, right - width));
        const top =
          dy < 0
            ? y - offset - height
            : dy > 0
              ? y + offset
              : Math.max(area.y + 2, Math.min(y - height / 2, bottom - height));
        if (left < area.x + 2 || top < area.y + 2 || left + width > right || top + height > bottom)
          continue;
        const x0 = left - gap,
          y0 = top - gap,
          x1 = left + width + gap,
          y1 = top + height + gap;
        if (
          placed.some(
            (box) => box.x < x1 && box.y < y1 && box.x + box.width > x0 && box.y + box.height > y0,
          )
        )
          continue;
        if (index.queryRect(x0, y0, x1, y1).length) continue;
        const box = { x: left, y: top, width, height };
        placed.push(box);
        return box;
      }
    }
    return null;
  };
}
