import { createHitIndex } from "../hit-index";
import type { HitRegion } from "../scene-model";

type Box = { x: number; y: number; width: number; height: number };
export type PlaceLabel = (x: number, y: number, width: number, height: number) => Box | null;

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

export function createLabelLayout<Row>(
  area: Box,
  obstacles: readonly HitRegion<Row>[],
): PlaceLabel {
  const right = area.x + area.width - 2;
  const bottom = area.y + area.height - 2;
  const index = createHitIndex(obstacles, {
    width: area.x + area.width,
    height: area.y + area.height,
  });
  const placed: Box[] = [];
  const gap = 3;
  return (x, y, width, height) => {
    for (const offset of [9, 17, 26]) {
      for (const [dx, dy] of directions) {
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
