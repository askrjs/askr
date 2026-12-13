import type { AxisProps, ScaleValue } from "../model";
import type { ResolvedScale, ScaleInput } from "../scales";
import type { SceneTick } from "../scene-model";

export interface MeasureText {
  (value: string, font?: string | null): number;
  height?(font: string | null): number;
}

// A mounted canvas resolves relative font sizes to pixels. During server rendering
// use the CSS defaults for relative units until the browser measures the label.
function fontPixels(font?: string | null) {
  const size = font?.match(/([\d.]+)(px|pt|rem|em)\b/i);
  if (!size) return 12;
  const unit = size[2]!.toLowerCase();
  return Number(size[1]) * (unit === "px" ? 1 : unit === "pt" ? 4 / 3 : 16) || 12;
}

export function textHeight(font: string | null, metrics?: TextMetrics) {
  const height = (metrics?.fontBoundingBoxAscent ?? 0) + (metrics?.fontBoundingBoxDescent ?? 0);
  return Math.ceil(Math.max(fontPixels(font) * 1.3, height));
}

// The server has no canvas. Mounted charts use the actual tick font instead.
export const estimateText: MeasureText = (value, font) =>
  Array.from(value).length * 7 * (font ? fontPixels(font) / 12 : 1);

function timeFormatter(values: readonly Date[], locale: string, utc: boolean) {
  // Measure calendar spacing in the displayed zone. Two local midnights can
  // be 23 hours apart, while two distinct instants can share the same clock time.
  const clock = (date: Date) => +date - (utc ? 0 : date.getTimezoneOffset() * 60_000);
  const first = values[0]!;
  const last = values[values.length - 1]!;
  const span = Math.abs(clock(last) - clock(first)) || Math.abs(+last - +first);
  let interval = span;
  let offsetChanges = false;
  for (let i = 1; i < values.length; i++) {
    const current = values[i]!;
    const previous = values[i - 1]!;
    const elapsed = +current - +previous;
    const local = clock(current) - clock(previous);
    if (local !== elapsed) offsetChanges = true;
    interval = Math.min(interval, Math.abs(local || elapsed));
  }
  const day = 86_400_000;
  const showTime = interval < day;
  const monthly =
    interval >= 28 * day &&
    values.every((value) => (utc ? value.getUTCDate() : value.getDate()) === 1);
  const showDay = !showTime || span >= day;
  const time = showTime
    ? ({
        hourCycle: "h23",
        hour: "2-digit",
        minute: "2-digit",
        ...(offsetChanges ? { timeZoneName: "shortOffset" } : {}),
        ...(interval < 60000 ? { second: "2-digit" } : {}),
        ...(interval < 1000 ? { fractionalSecondDigits: 3 } : {}),
      } as const)
    : {};
  return new Intl.DateTimeFormat(locale, {
    timeZone: utc ? "UTC" : undefined,
    ...(showDay ? { month: "short", day: monthly ? undefined : "numeric" } : {}),
    ...(span >= 365 * day || monthly ? { year: "numeric" } : {}),
    ...time,
  });
}

function defaultFormatter(
  values: readonly ScaleInput[],
  locale: string,
  scale: ResolvedScale,
  maxWidth: number,
  measure: MeasureText,
) {
  const dates = values.filter((value): value is Date => value instanceof Date);
  const dateFormat = dates.length ? timeFormatter(dates, locale, scale.type === "utc") : undefined;
  let numbers: Intl.NumberFormat | undefined;
  let scientific: Intl.NumberFormat | undefined;
  let ungrouped: Intl.NumberFormat | undefined;
  return (value: ScaleValue) => {
    if (value instanceof Date) return dateFormat!.format(value);
    if (typeof value !== "number") return value;
    // A clipped number loses its magnitude or its distinguishing digits.
    // Keep the full value, trying a shorter exact representation if necessary.
    const options = { maximumSignificantDigits: 17 };
    numbers ??= new Intl.NumberFormat(locale, options);
    const standard = numbers.format(value);
    if (
      (value === 0 || (Math.abs(value) >= 1e-4 && Math.abs(value) < 1e9)) &&
      measure(standard) <= maxWidth
    )
      return standard;
    scientific ??= new Intl.NumberFormat(locale, { ...options, notation: "scientific" });
    ungrouped ??= new Intl.NumberFormat(locale, { ...options, useGrouping: false });
    const plain = ungrouped.format(value);
    const exponent = scientific.format(value);
    return measure(exponent) < measure(plain) ? exponent : plain;
  };
}

export function fitLabel(label: string, available: number, measure: MeasureText): string {
  if (measure(label) <= available) return label;
  const chars = Array.from(label);
  let lo = 0,
    hi = chars.length;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (measure(chars.slice(0, mid).join("") + "…") <= available) lo = mid;
    else hi = mid;
  }
  return lo ? chars.slice(0, lo).join("") + "…" : "";
}

function tickValues(scale: ResolvedScale, count: number, samples?: readonly unknown[]) {
  // Sparse time series are easier to read at the actual observations. A
  // histogram supplies bin boundaries too, which are meaningful tick positions.
  if (
    samples &&
    (scale.type === "time" || scale.type === "utc") &&
    samples.length &&
    samples.length <= count * 4
  ) {
    const values = new Set<number>();
    for (const sample of samples) {
      if (!(sample instanceof Date) || !Number.isFinite(+sample)) continue;
      values.add(+sample);
      if (values.size > count) break;
    }
    if (values.size >= 2 && values.size <= count) {
      const ordered = [...values].sort((a, b) => a - b);
      if (
        ordered[0] === Number(scale.domain[0]) &&
        ordered[ordered.length - 1] === Number(scale.domain[1])
      )
        return ordered.map((value) => new Date(value));
    }
  }
  const ticks = scale.ticks(count);
  if (scale.type === "log" && ticks.length > count + 1) {
    // Keep major ticks and familiar subdivisions rather than labeling every
    // integer in each decade.
    const major = ticks.filter((value) => {
      const n = Number(value);
      const mantissa = n / 10 ** Math.floor(Math.log10(n));
      return [1, 2, 5].some((step) => Math.abs(mantissa - step) < 1e-8);
    });
    if (major.length >= 2) return major;
  }
  return ticks;
}

export function layoutTicks(
  spec: AxisProps,
  scale: ResolvedScale,
  horizontal: boolean,
  locale: string,
  width: number,
  measure: MeasureText,
  samples?: readonly unknown[],
): SceneTick[] {
  const span = Math.abs(Number(scale.range[scale.range.length - 1]) - Number(scale.range[0]));
  const count = spec.tickCount ?? Math.max(2, Math.round(span / (horizontal ? 80 : 48)));
  const values = tickValues(scale, count, spec.tickCount == null ? samples : undefined);
  // At high zoom short category names can still fit beside the bars. Let
  // them use up to half the width before shortening them.
  const verticalBudget = Math.min(width * 0.52, Math.max(68, width * 0.34 - 12));
  const maxWidth = horizontal
    ? Math.max(24, Math.min(width - 8, span * 0.6))
    : Math.max(30, Math.floor(verticalBudget) - (spec.label ? 20 : 0));
  const format = spec.tickFormat ?? defaultFormatter(values, locale, scale, maxWidth, measure);
  const candidates: { tick: SceneTick; start: number; end: number }[] = [];
  // Do not measure tens of thousands of categories for a few hundred
  // pixels. Explicit formatters can intentionally hide arbitrary categories.
  const stride = scale.step && !spec.tickFormat ? Math.max(1, Math.floor(12 / scale.step)) : 1;
  for (let index = 0; index < values.length; index++) {
    if (index % stride && index !== values.length - 1) continue;
    const value = values[index]!;
    if (typeof value === "boolean") continue;
    const mapped = scale.map(value);
    if (typeof mapped !== "number" || !Number.isFinite(mapped)) continue;
    const position = mapped + (scale.bandwidth ?? 0) / 2;
    const raw = format(value);
    const rawWidth = measure(raw);
    const categorical = typeof value === "string";
    if (!categorical && rawWidth > (horizontal ? width - 8 : width * 0.52)) continue;
    const label = categorical && rawWidth > maxWidth ? fitLabel(raw, maxWidth, measure) : raw;
    if (!label) continue;
    const half = horizontal ? (raw === label ? rawWidth : measure(label)) / 2 : 7;
    const center = horizontal ? Math.max(half + 3, Math.min(width - half - 3, position)) : position;
    const tick = Object.freeze({
      value,
      position,
      label,
      ...(center !== position ? { labelOffset: center - position } : {}),
    });
    candidates.push({ tick, start: center - half, end: center + half });
  }
  // Work in screen order even for reversed/logarithmic axes. Give the two
  // boundary labels priority over intermediate labels.
  const reversed =
    (candidates[0]?.tick.position ?? 0) > (candidates[candidates.length - 1]?.tick.position ?? 0);
  if (reversed) candidates.reverse();
  const ticks: SceneTick[] = [];
  const last = candidates[candidates.length - 1];
  const gap = horizontal ? 10 : 4;
  let edge = -Infinity;
  for (const candidate of candidates) {
    if (candidate.start < edge + gap) continue;
    if (ticks.length && last && candidate !== last && candidate.end + gap > last.start) continue;
    ticks.push(candidate.tick);
    edge = candidate.end;
  }
  // Redistribute retained labels on regular axes instead of leaving a
  // single wide gap before the last label.
  if (ticks.length > 2 && ticks.length < candidates.length) {
    const spacing = (last!.tick.position - candidates[0]!.tick.position) / (candidates.length - 1);
    if (
      candidates.every(
        ({ tick }, i) => Math.abs(tick.position - candidates[0]!.tick.position - i * spacing) < 1,
      )
    ) {
      const even = ticks.map(
        (_, i) => candidates[Math.round((i * (candidates.length - 1)) / (ticks.length - 1))]!,
      );
      if (even.every((item, i) => !i || item.start >= even[i - 1]!.end + gap)) {
        const result = even.map((item) => item.tick);
        return reversed ? result.reverse() : result;
      }
    }
  }
  return reversed ? ticks.reverse() : ticks;
}
