import { isChannelExpression } from "../expressions";
import type { HitRegion } from "../scene-model";
import { prefersReducedMotion, transitionDurationMs } from "../controller";
import { inspectionCache, type InspectionCache, type ControllerState } from "./state";

type RecordValues = Readonly<Record<string, unknown>>;

function formatValue<Row>(value: unknown, cache: InspectionCache<Row>, utc: boolean): string {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return "missing";
    const dates = (cache.dates ??= new Map<string, Intl.DateTimeFormat>());
    const key =
      (utc ? "utc" : "local") + (value.getMilliseconds() ? "ms" : value.getSeconds() ? "s" : "m");
    let formatter = dates.get(key);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(cache.locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        ...(value.getSeconds() || value.getMilliseconds() ? { second: "2-digit" as const } : {}),
        ...(value.getMilliseconds() ? { fractionalSecondDigits: 3 } : {}),
        timeZone: utc ? "UTC" : undefined,
      });
      dates.set(key, formatter);
    }
    const date = formatter.format(value);
    return utc ? date + " UTC" : date;
  }
  if (value == null) return "missing";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "missing";
    cache.numbers ??= new Intl.NumberFormat(cache.locale, { maximumSignificantDigits: 17 });
    return cache.numbers.format(value);
  }
  return String(value);
}

function labelFor(name: string, input: unknown): string {
  const label = typeof input === "string" ? input : isChannelExpression(input) ? input.kind : name;
  const words = label.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function isAggregate(props: RecordValues): boolean {
  return (
    (isChannelExpression(props.x) && props.x.kind === "bin") ||
    (isChannelExpression(props.y) && ["count", "sum", "mean"].includes(props.y.kind))
  );
}

/** Only requested fields may read from the row. A group's representative row is not its value. */
function tooltipRecord<Row>(
  hit: HitRegion<Row>,
  channels: readonly string[] | null | undefined,
  props: RecordValues,
): RecordValues {
  if (!channels) return hit.channels;
  const aggregate = isAggregate(props);
  const entries: [string, unknown][] = [];
  for (const name of channels) {
    if (
      Object.prototype.hasOwnProperty.call(hit.channels, name) &&
      hit.channels[name] !== undefined
    ) {
      entries.push([name, hit.channels[name]]);
    } else if (
      !aggregate &&
      hit.row != null &&
      Object.prototype.hasOwnProperty.call(hit.row, name)
    ) {
      entries.push([name, (hit.row as RecordValues)[name]]);
    }
  }
  return Object.freeze(Object.fromEntries(entries));
}

function renderContent<Row>(
  tooltip: HTMLElement,
  state: ControllerState<Row>,
  primary: HitRegion<Row>,
) {
  const { tooltipChannels, tooltipFormat } = state.scene.interactions;
  const cache = inspectionCache(state, state.hitIndex.regions);
  const layer = (hit: HitRegion<Row>) => cache.layers[hit.markOrdinal ?? 0]?.props ?? {};
  if (tooltipFormat) {
    tooltip.textContent = tooltipFormat(tooltipRecord(primary, tooltipChannels, layer(primary)));
    return;
  }

  const { x, x0, x1 } = primary.channels;
  const props = layer(primary);
  const scaleName = String(
    props.orientation === "horizontal" ? (props.yScale ?? "y") : (props.xScale ?? "x"),
  );
  const utc = state.scene.scales[scaleName]?.type === "utc";
  const axisLabel = state.scene.axes.find((axis) => axis.scale === scaleName)?.label;
  const xName =
    typeof x === "number" && typeof props.x === "string"
      ? (axisLabel || labelFor("x", props.x)) + " "
      : "";
  const bin = x0 != null && x1 != null;
  const formatX = (value: unknown) => formatValue(value, cache, utc);
  const heading = document.createElement("strong");
  heading.className = "ak-plot-tooltip-heading";
  heading.dataset.slot = "plot-tooltip-heading";
  heading.textContent =
    primary.title ||
    (bin ? formatX(x0) + " – " + formatX(x1) : x != null ? xName + formatX(x) : "");
  const rows = document.createElement("dl");
  rows.className = "ak-plot-tooltip-values";
  rows.dataset.slot = "plot-tooltip-values";
  const details = new Map<string, { term: HTMLElement; content: HTMLElement }>();
  for (const hit of state.hoverCohort) {
    const inputs = layer(hit);
    const series =
      hit.series &&
      state.scene.legends
        .find((legend) => legend.scale === (inputs.colorScale ?? "color"))
        ?.items.find((item) => item.value === hit.series);
    const seriesLabel = series
      ? series.label
      : hit.channels.group != null
        ? formatValue(hit.channels.group, cache, utc)
        : undefined;
    const aggregate = isAggregate(inputs);
    const record = tooltipRecord(hit, tooltipChannels, inputs);
    const values = Object.entries(aggregate && !Object.keys(record).length ? hit.channels : record);
    const colorField = inputs.group ?? inputs.fill ?? inputs.category ?? inputs.stroke;
    for (const [name, value] of values) {
      if (value === undefined || (!tooltipChannels && value == null)) continue;
      if (name === "series" && value === hit.series) continue;
      if (
        !primary.title &&
        ((bin && (name === "x0" || name === "x1")) ||
          (x != null && (name === "x" || name === inputs.x)))
      )
        continue;
      if (primary.title && (name === inputs.title || value === primary.title)) continue;
      const seriesField = name === colorField || (inputs.group != null && name === "group");
      if (seriesLabel && seriesField && values.length > 1) continue;
      const metric = labelFor(name, inputs[name]);
      const label =
        seriesLabel && seriesLabel !== heading.textContent && !seriesField
          ? metric === "Value"
            ? seriesLabel
            : seriesLabel + " · " + metric
          : metric;
      const detail = formatValue(value, cache, utc);
      // A point over a line can encode the same measurement. Keep its series label once.
      const identity = JSON.stringify([hit.key, metric, detail]);
      const previous = details.get(identity);
      if (previous && (!series || previous.term.dataset.series)) continue;
      const term = document.createElement("dt");
      const content = document.createElement("dd");
      if (series) {
        term.dataset.series = series.label;
        term.style.setProperty("--ak-chart-series-color", series.color);
      }
      term.textContent = label;
      content.textContent = detail;
      details.set(identity, { term, content });
    }
  }
  for (const { term, content } of details.values()) rows.append(term, content);
  tooltip.replaceChildren(
    ...(heading.textContent ? [heading] : []),
    ...(rows.childElementCount ? [rows] : []),
  );
}

export function updateTooltip<Row>(state: ControllerState<Row>, x: number, y: number): void {
  const tooltip = state.tooltip;
  const primary = state.hoverCohort[0];
  if (!tooltip || !state.scene.interactions.tooltip || !primary) {
    hideTooltip(state);
    return;
  }
  renderContent(tooltip, state, primary);
  if (!tooltip.textContent) {
    hideTooltip(state);
    return;
  }
  if (state.tooltipHideTimer != null) clearTimeout(state.tooltipHideTimer);
  state.tooltipHideTimer = null;
  tooltip.hidden = false;
  tooltip.dataset.open = "true";
  tooltip.setAttribute("aria-hidden", "false");
  positionTooltip(state, x, y);
}

export function positionTooltip<Row>(state: ControllerState<Row>, x: number, y: number): void {
  const tooltip = state.tooltip;
  if (!tooltip || tooltip.hidden) return;
  const frame = tooltip.offsetParent instanceof HTMLElement ? tooltip.offsetParent : state.host;
  const frameWidth = frame.clientWidth || state.scene.width;
  const frameHeight = frame.clientHeight || state.scene.height;
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  const left = x + width + 20 <= frameWidth ? x + 12 : x - width - 12;
  const top = y + height + 20 <= frameHeight ? y + 12 : y - height - 12;
  tooltip.style.left = Math.max(8, Math.min(frameWidth - width - 8, left)) + "px";
  tooltip.style.top = Math.max(8, Math.min(frameHeight - height - 8, top)) + "px";
}

export function hideTooltip<Row>(state: ControllerState<Row>): void {
  const tooltip = state.tooltip;
  if (!tooltip) return;
  tooltip.removeAttribute("data-open");
  tooltip.setAttribute("aria-hidden", "true");
  if (tooltip.hidden || state.tooltipHideTimer != null) return;
  if (state.destroyed || prefersReducedMotion(state)) {
    tooltip.hidden = true;
    return;
  }
  state.tooltipHideTimer = setTimeout(() => {
    tooltip.hidden = true;
    state.tooltipHideTimer = null;
  }, transitionDurationMs(state.host));
}
