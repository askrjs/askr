import { isChannelExpression, isRowTransform } from "./expressions";
import type {
  BinOptions,
  ChannelExpression,
  PlotChannelValue,
  PlotKey,
  RowTransform,
  ScaleValue,
  StackOptions,
  WindowOperation,
} from "./model";

export interface Bin {
  readonly x0: number;
  readonly x1: number;
  readonly indices: readonly number[];
}

export interface StackDatum<Key = unknown, Series = unknown> {
  readonly key: Key;
  readonly series: Series;
  readonly value: number;
  readonly index: number;
}

export interface StackedDatum<Key = unknown, Series = unknown> extends StackDatum<Key, Series> {
  readonly y0: number;
  readonly y1: number;
}

export interface RegressionResult {
  readonly slope: number;
  readonly intercept: number;
  readonly r2: number;
  readonly predict: (x: number) => number;
}

export interface PartitionDatum<Row> {
  readonly row: Row;
  readonly id: PlotKey;
  readonly parentId: PlotKey | null;
  readonly depth: number;
  readonly value: number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function toComparableNumber(value: unknown): number | null {
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  return isFiniteNumber(value) ? value : null;
}

export function readChannel<Row>(
  row: Readonly<Row>,
  index: number,
  input: unknown,
): PlotChannelValue {
  if (typeof input === "function") {
    return (input as (value: Readonly<Row>, position: number) => PlotChannelValue)(row, index);
  }
  if (typeof input === "string") {
    return (row as Record<string, PlotChannelValue>)[input];
  }
  if (!isChannelExpression(input)) return undefined;

  switch (input.kind) {
    case "constant":
      return input.options.value as PlotChannelValue;
    case "count":
      return 1;
    case "bin":
    case "sum":
    case "mean":
    case "group":
    case "stack":
    case "normalize":
    case "moving-window":
    case "moving-average":
    case "regression":
      return readChannel<Row>(row, index, input.input);
  }
}

export function evaluateChannel<Row>(rows: readonly Row[], input: unknown): readonly unknown[] {
  if (!isChannelExpression(input)) {
    return Object.freeze(rows.map((row, index) => readChannel<Row>(row, index, input)));
  }

  if (input.kind === "moving-window" || input.kind === "moving-average") {
    const source = rows.map((row, index) => {
      const value = readChannel<Row>(row, index, input.input);
      return isFiniteNumber(value) ? value : null;
    });
    return movingWindowValues(source, {
      window: Number(input.options.window),
      operation:
        input.kind === "moving-average"
          ? "mean"
          : ((input.options.operation as WindowOperation | undefined) ?? "mean"),
      partial: input.options.partial !== false,
    });
  }

  if (input.kind === "regression") {
    const y = rows.map((row, index) =>
      toComparableNumber(readChannel<Row>(row, index, input.input)),
    );
    const xInput = input.options.x;
    const x = rows.map((row, index) =>
      xInput === undefined ? index : toComparableNumber(readChannel<Row>(row, index, xInput)),
    );
    const regression = linearRegression(x, y);
    return Object.freeze(x.map((value) => (value == null ? null : regression.predict(value))));
  }

  return Object.freeze(rows.map((row, index) => readChannel<Row>(row, index, input)));
}

export function applyRowTransforms<Row>(
  rows: readonly Row[],
  transforms: RowTransform<Row> | readonly RowTransform<Row>[] | undefined,
): readonly Row[] {
  return transformRowsWithIndices(rows, transforms).rows;
}

// A row object can occur more than once. Order the input indices so each
// observation keeps its identity while accessors see the current row order.
export function transformRowsWithIndices<Row>(
  rows: readonly Row[],
  transforms: RowTransform<Row> | readonly RowTransform<Row>[] | undefined,
): { rows: readonly Row[]; indices?: readonly number[] } {
  if (!transforms) return { rows };
  const list = Array.isArray(transforms) ? transforms : [transforms];
  if (list.length === 0) return { rows };
  let indices = rows.map((_, index) => index);

  for (const descriptor of list) {
    if (!isRowTransform<Row>(descriptor)) {
      throw new TypeError("Invalid plot row transform.");
    }
    if (descriptor.kind === "filter") {
      const predicate = descriptor.options.predicate as (
        row: Readonly<Row>,
        index: number,
      ) => boolean;
      indices = indices.filter((original, index) => predicate(rows[original]!, index));
    } else if (descriptor.kind === "sort") {
      const by = descriptor.options.by;
      const direction = descriptor.options.direction === "descending" ? -1 : 1;
      indices = indices
        .map((original, index) => ({
          original,
          value: readChannel<Row>(rows[original]!, index, by),
        }))
        .sort((left, right) => compareValues(left.value, right.value, direction))
        .map(({ original }) => original);
    }
  }

  return { rows: Object.freeze(indices.map((index) => rows[index]!)), indices };
}

function compareValues(left: unknown, right: unknown, direction: 1 | -1): number {
  const leftValue = sortableValue(left);
  const rightValue = sortableValue(right);
  // Missing values stay last in both directions.
  if (leftValue === null || rightValue === null) {
    return Number(leftValue === null) - Number(rightValue === null);
  }
  if (leftValue < rightValue) return -direction;
  if (leftValue > rightValue) return direction;
  return 0;
}

function sortableValue(value: unknown): {} | null {
  if (value == null) return null;
  const comparable = value instanceof Date ? value.getTime() : value;
  return typeof comparable === "number" && !Number.isFinite(comparable) ? null : comparable;
}

export function createBins(
  values: readonly (number | Date | null | undefined)[],
  options: BinOptions = {},
): readonly Bin[] {
  if (options.interval !== undefined && options.thresholds !== undefined) {
    throw new TypeError("Bin options cannot specify both interval and thresholds.");
  }
  if (
    options.interval !== undefined &&
    (!Number.isFinite(options.interval) || options.interval <= 0)
  ) {
    throw new RangeError("Bin interval must be a finite positive number.");
  }
  if (
    typeof options.thresholds === "number" &&
    (!Number.isFinite(options.thresholds) || options.thresholds < 1)
  ) {
    throw new RangeError("Bin threshold count must be a finite number of at least one.");
  }
  if (
    Array.isArray(options.thresholds) &&
    options.thresholds.some((value) => !Number.isFinite(value))
  ) {
    throw new TypeError("Every explicit bin threshold must be finite.");
  }
  if (
    options.domain &&
    (options.domain.length !== 2 ||
      options.domain.some((value) => toComparableNumber(value) === null))
  ) {
    throw new TypeError("An explicit bin domain requires exactly two finite values.");
  }
  const numeric = values.map(toComparableNumber);
  const finite = numeric.filter((value): value is number => value !== null);
  if (finite.length === 0) return Object.freeze([]);

  const explicitDomain = options.domain?.map(toComparableNumber);
  let detectedMin = Number.POSITIVE_INFINITY;
  let detectedMax = Number.NEGATIVE_INFINITY;
  for (const value of finite) {
    if (value < detectedMin) detectedMin = value;
    if (value > detectedMax) detectedMax = value;
  }
  let min = explicitDomain?.[0] ?? detectedMin;
  let max = explicitDomain?.[1] ?? detectedMax;
  if (min == null || max == null) return Object.freeze([]);
  if (max < min) [min, max] = [max, min];
  if (max === min) {
    const padding = Math.abs(min || 1) * 0.5;
    min -= padding;
    max += padding;
  }

  let thresholds: number[];
  if (Array.isArray(options.thresholds)) {
    thresholds = [
      ...new Set(
        options.thresholds
          .filter((value) => value > min && value < max)
          .sort((left, right) => left - right),
      ),
    ];
  } else {
    const requested =
      options.interval && options.interval > 0
        ? Math.ceil((max - min) / options.interval)
        : typeof options.thresholds === "number"
          ? options.thresholds
          : sturgesThreshold(finite.length);
    const count = Math.max(1, Math.floor(requested));
    const step =
      options.interval && options.interval > 0 ? options.interval : niceStep(max - min, count);
    const first = options.interval ? min : Math.floor(min / step) * step;
    const last = options.interval ? max : Math.ceil(max / step) * step;
    min = first;
    max = last;
    thresholds = [];
    // Multiply rather than accumulate, and ignore a threshold that only float
    // error separates from the upper bound. It would add a sliver of a bin.
    const tolerance = Math.max(step * 1e-9, Math.abs(last) * Number.EPSILON * 4);
    for (let index = 1; thresholds.length < 10_000; index += 1) {
      const value = first + index * step;
      if (!(value < last - tolerance)) break;
      thresholds.push(value);
    }
  }

  const edges = [min, ...thresholds, max];
  const bins = edges.slice(0, -1).map((x0, index) => ({
    x0,
    x1: edges[index + 1]!,
    indices: [] as number[],
  }));

  for (let index = 0; index < numeric.length; index += 1) {
    const value = numeric[index];
    if (value == null || value < min || value > max) continue;
    const binIndex = value === max ? bins.length - 1 : bisectRight(thresholds, value);
    bins[binIndex]?.indices.push(index);
  }

  return Object.freeze(
    bins.map((bin) => Object.freeze({ ...bin, indices: Object.freeze(bin.indices) })),
  );
}

function bisectRight(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (value < sorted[middle]!) high = middle;
    else low = middle + 1;
  }
  return low;
}

function sturgesThreshold(length: number): number {
  return Math.max(1, Math.ceil(Math.log2(length)) + 1);
}

function niceStep(span: number, count: number): number {
  const raw = Math.abs(span) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  const error = raw / power;
  const factor = error >= 7.5 ? 10 : error >= 3.5 ? 5 : error >= 1.5 ? 2 : 1;
  return factor * power;
}

export function aggregateBy<Key>(
  values: readonly (number | null | undefined)[],
  keys: readonly Key[],
  operation: "count" | "sum" | "mean",
): ReadonlyMap<Key, number> {
  if (!["count", "sum", "mean"].includes(operation)) {
    throw new TypeError(`Unsupported aggregate operation ${String(operation)}.`);
  }
  const groups = new Map<Key, { sum: number; count: number }>();
  for (let index = 0; index < keys.length; index += 1) {
    const value = values[index];
    if (operation !== "count" && !isFiniteNumber(value)) continue;
    const group = groups.get(keys[index]!) ?? { sum: 0, count: 0 };
    group.count += 1;
    if (isFiniteNumber(value)) group.sum += value;
    groups.set(keys[index]!, group);
  }
  return new Map(
    [...groups].map(([key, group]) => [
      key,
      operation === "count"
        ? group.count
        : operation === "mean"
          ? group.sum / group.count
          : group.sum,
    ]),
  );
}

export function stackValues<Key, Series>(
  data: readonly StackDatum<Key, Series>[],
  options: StackOptions = {},
): readonly StackedDatum<Key, Series>[] {
  if (options.offset !== undefined && !["zero", "diverging", "expand"].includes(options.offset)) {
    throw new TypeError(`Unsupported stack offset ${String(options.offset)}.`);
  }
  if (
    options.order !== undefined &&
    !["none", "ascending", "descending", "inside-out"].includes(options.order)
  ) {
    throw new TypeError(`Unsupported stack order ${String(options.order)}.`);
  }
  const grouped = new Map<Key, StackDatum<Key, Series>[]>();
  for (const datum of data) {
    if (!isFiniteNumber(datum.value)) continue;
    const group = grouped.get(datum.key) ?? [];
    group.push(datum);
    grouped.set(datum.key, group);
  }

  const result: StackedDatum<Key, Series>[] = [];
  for (const group of grouped.values()) {
    const ordered = orderStack(group, options.order ?? "none");
    if (options.offset === "zero") {
      let cursor = 0;
      for (const datum of ordered) {
        const y0 = cursor;
        cursor += datum.value;
        result.push(Object.freeze({ ...datum, y0, y1: cursor }));
      }
      continue;
    }
    const positiveTotal = ordered.reduce((total, datum) => total + Math.max(0, datum.value), 0);
    const negativeTotal = ordered.reduce(
      (total, datum) => total + Math.abs(Math.min(0, datum.value)),
      0,
    );
    let positive = 0;
    let negative = 0;
    for (const datum of ordered) {
      const divisor =
        options.offset === "expand"
          ? datum.value < 0
            ? negativeTotal || 1
            : positiveTotal || 1
          : 1;
      const value = datum.value / divisor;
      const y0 = value < 0 ? negative : positive;
      const y1 = y0 + value;
      if (value < 0) negative = y1;
      else positive = y1;
      result.push(Object.freeze({ ...datum, y0, y1 }));
    }
  }

  result.sort((left, right) => left.index - right.index);
  return Object.freeze(result);
}

function orderStack<Key, Series>(
  data: readonly StackDatum<Key, Series>[],
  order: NonNullable<StackOptions["order"]>,
): StackDatum<Key, Series>[] {
  if (order === "none") return [...data];
  const sorted = [...data].sort((left, right) => left.value - right.value);
  if (order === "descending") sorted.reverse();
  if (order !== "inside-out") return sorted;
  const result: StackDatum<Key, Series>[] = [];
  let left = 0;
  let right = 0;
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const datum = sorted[index]!;
    if (left <= right) {
      result.unshift(datum);
      left += Math.abs(datum.value);
    } else {
      result.push(datum);
      right += Math.abs(datum.value);
    }
  }
  return result;
}

export function movingWindowValues(
  values: readonly (number | null | undefined)[],
  options: { window: number; operation?: WindowOperation; partial?: boolean },
): readonly (number | null)[] {
  if (!Number.isFinite(options.window) || options.window < 1) {
    throw new RangeError("Moving-window size must be a finite number of at least one.");
  }
  if (
    options.operation !== undefined &&
    !["sum", "mean", "min", "max"].includes(options.operation)
  ) {
    throw new TypeError(`Unsupported moving-window operation ${String(options.operation)}.`);
  }
  const window = Math.floor(options.window);
  const operation = options.operation ?? "mean";
  const partial = options.partial !== false;
  const result: (number | null)[] = Array.from({ length: values.length }, () => null);

  if (operation === "min" || operation === "max") {
    // Keep only candidates that can win a later window, in winning order.
    // Strict comparisons retain the first equal value (including signed zero).
    const queue: { index: number; value: number }[] = [];
    let head = 0;
    for (let index = 0; index < values.length; index++) {
      if (head < queue.length && queue[head]!.index <= index - window) head++;
      if (head >= window) {
        queue.splice(0, head);
        head = 0;
      }
      const value = values[index];
      if (isFiniteNumber(value)) {
        while (queue.length > head) {
          const last = queue[queue.length - 1]!.value;
          if (operation === "min" ? last <= value : last >= value) break;
          queue.pop();
        }
        queue.push({ index, value });
      }
      if (partial || index + 1 >= window) result[index] = queue[head]?.value ?? null;
    }
    return Object.freeze(result);
  }

  // A window spans a suffix of the preceding block and a prefix of this
  // block. Build each suffix once, without subtracting expired samples. This
  // keeps roundoff from leaking across windows and bounds reads even on overflow.
  const size = Math.min(window, Math.max(0, values.length - window));
  const suffixSum = new Float64Array(size);
  const suffixError = new Float64Array(size);
  const suffixCount = new Uint32Array(size);

  // Leave enough headroom to add up to an array's worth of finite values.
  // A power of two scales exactly except at the subnormal boundary. Keep
  // both that residue and the compensated summation error in original units.
  const scale = 2 ** 32;
  let sum = 0;
  let error = 0;
  let count = 0;
  function add(value: number | null | undefined) {
    if (!isFiniteNumber(value)) return;
    const scaled = value / scale;
    const next = sum + scaled;
    const lost = Math.abs(sum) >= Math.abs(scaled) ? sum - next + scaled : scaled - next + sum;
    error += lost * scale + (value - scaled * scale);
    sum = next;
    count++;
  }

  for (let start = 0; start < values.length; start += window) {
    if (start > 0) {
      sum = error = count = 0;
      // At offset i the first i+1 samples of the old block have expired.
      // The last suffix is always empty.
      for (let i = window - 2; i >= 0; i--) {
        add(values[start - window + i + 1]);
        if (i >= size) continue;
        suffixSum[i] = sum;
        suffixError[i] = error;
        suffixCount[i] = count;
      }
    }
    sum = error = count = 0;
    const end = Math.min(start + window, values.length);
    for (let index = start; index < end; index++) {
      add(values[index]);
      if (!partial && index + 1 < window) continue;
      const offset = index - start;
      const samples = count + (start ? suffixCount[offset]! : 0);
      if (!samples) continue;
      const total = start
        ? (sum + suffixSum[offset]!) * scale + (error + suffixError[offset]!)
        : sum * scale + error;
      result[index] = operation === "sum" ? total : total / samples;
    }
  }

  return Object.freeze(result);
}

export function linearRegression(
  xValues: readonly (number | null | undefined)[],
  yValues: readonly (number | null | undefined)[],
): RegressionResult {
  let count = 0;
  let meanX = 0;
  let meanY = 0;
  let covariance = 0;
  let varianceX = 0;
  for (let index = 0; index < Math.min(xValues.length, yValues.length); index += 1) {
    const x = xValues[index];
    const y = yValues[index];
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) continue;
    count += 1;
    const dx = x - meanX;
    meanX += dx / count;
    const dy = y - meanY;
    meanY += dy / count;
    covariance += dx * (y - meanY);
    varianceX += dx * (x - meanX);
  }

  const slope = count > 1 && varianceX !== 0 ? covariance / varianceX : 0;
  const intercept = meanY - slope * meanX;
  let residual = 0;
  let total = 0;
  for (let index = 0; index < Math.min(xValues.length, yValues.length); index += 1) {
    const x = xValues[index];
    const y = yValues[index];
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) continue;
    residual += (y - (slope * x + intercept)) ** 2;
    total += (y - meanY) ** 2;
  }

  return Object.freeze({
    slope,
    intercept,
    r2: total === 0 ? 1 : Math.max(0, 1 - residual / total),
    predict: (x: number) => meanY + slope * (x - meanX),
  });
}

export function partitionRows<Row>(
  rows: readonly Row[],
  options: {
    id: unknown;
    parentId?: unknown;
    children?: unknown;
    value: unknown;
    padding?: number;
  },
): readonly PartitionDatum<Row>[] {
  if (options.padding !== undefined && (!Number.isFinite(options.padding) || options.padding < 0)) {
    throw new RangeError("Partition padding must be a finite non-negative number.");
  }
  type Node = {
    row: Row;
    sourceIndex: number;
    id: PlotKey;
    parentId: PlotKey | null;
    ownValue: number;
    value: number;
    children: Node[];
  };

  const nodes = new Map<PlotKey, Node>();
  const roots: Node[] = [];
  const visitNested = (row: Row, sourceIndex: number, parentId: PlotKey | null): Node => {
    const idValue = readChannel<Row>(row, sourceIndex, options.id);
    if (typeof idValue !== "string" && typeof idValue !== "number") {
      throw new TypeError(`Partition id must be a string or number at row ${sourceIndex}.`);
    }
    if (typeof idValue === "number" && !Number.isFinite(idValue)) {
      throw new TypeError(`Partition id must be finite at row ${sourceIndex}.`);
    }
    if (nodes.has(idValue)) throw new Error(`Duplicate partition id ${String(idValue)}.`);
    const ownValue = readChannel<Row>(row, sourceIndex, options.value);
    const node: Node = {
      row,
      sourceIndex,
      id: idValue,
      parentId,
      ownValue: isFiniteNumber(ownValue) ? Math.max(0, ownValue) : 0,
      value: 0,
      children: [],
    };
    nodes.set(idValue, node);
    if (options.children !== undefined) {
      const children = readChannel<Row>(row, sourceIndex, options.children);
      if (children != null && !Array.isArray(children)) {
        throw new TypeError(`Partition children must be an array at row ${sourceIndex}.`);
      }
      if (Array.isArray(children)) {
        node.children = children.map((child, childIndex) =>
          visitNested(child as Row, childIndex, idValue),
        );
      }
    }
    return node;
  };

  if (options.children !== undefined) {
    rows.forEach((row, index) => roots.push(visitNested(row, index, null)));
  } else {
    rows.forEach((row, index) => {
      const id = readChannel<Row>(row, index, options.id);
      const parent =
        options.parentId === undefined ? null : readChannel<Row>(row, index, options.parentId);
      if (typeof id !== "string" && typeof id !== "number") {
        throw new TypeError(`Partition id must be a string or number at row ${index}.`);
      }
      if (typeof id === "number" && !Number.isFinite(id)) {
        throw new TypeError(`Partition id must be finite at row ${index}.`);
      }
      if (parent != null && typeof parent !== "string" && typeof parent !== "number") {
        throw new TypeError(
          `Partition parent id must be a string, number, or null at row ${index}.`,
        );
      }
      if (typeof parent === "number" && !Number.isFinite(parent)) {
        throw new TypeError(`Partition parent id must be finite at row ${index}.`);
      }
      if (nodes.has(id)) throw new Error(`Duplicate partition id ${String(id)}.`);
      const rawValue = readChannel<Row>(row, index, options.value);
      nodes.set(id, {
        row,
        sourceIndex: index,
        id,
        parentId: typeof parent === "string" || typeof parent === "number" ? parent : null,
        ownValue: isFiniteNumber(rawValue) ? Math.max(0, rawValue) : 0,
        value: 0,
        children: [],
      });
    });
    for (const node of nodes.values()) {
      const parent = node.parentId == null ? undefined : nodes.get(node.parentId);
      if (parent) parent.children.push(node);
      else if (node.parentId == null) roots.push(node);
      else {
        throw new Error(
          `Partition node ${String(node.id)} references unknown parent ${String(node.parentId)}.`,
        );
      }
    }
    if (roots.length === 0 && nodes.size > 0) {
      throw new Error("Partition cycle detected: no root node exists.");
    }
  }

  const seen = new Set<PlotKey>();
  const visited = new Set<PlotKey>();
  const total = (node: Node): number => {
    if (seen.has(node.id)) throw new Error(`Partition cycle detected at ${String(node.id)}.`);
    seen.add(node.id);
    const childrenTotal = node.children.reduce((sum, child) => sum + total(child), 0);
    seen.delete(node.id);
    visited.add(node.id);
    node.value = Math.max(node.ownValue, childrenTotal);
    return node.value;
  };
  roots.forEach(total);
  if (visited.size !== nodes.size) {
    throw new Error("Partition cycle detected among disconnected nodes.");
  }
  const maxDepth = findMaxDepth(roots, 0);
  const padding = Math.max(0, Number(options.padding) || 0);
  const result: PartitionDatum<Row>[] = [];
  const layout = (nodesAtDepth: readonly Node[], x0: number, x1: number, depth: number) => {
    const siblingValue = nodesAtDepth.reduce((sum, node) => sum + node.value, 0);
    const equalWeights = siblingValue === 0;
    const totalValue = equalWeights ? nodesAtDepth.length : siblingValue;
    let cursor = x0;
    for (const node of nodesAtDepth) {
      const weight = equalWeights ? 1 : node.value;
      const span = (x1 - x0) * (weight / totalValue);
      const next = cursor + span;
      const inset = Math.min(padding / 2, span / 2);
      result.push(
        Object.freeze({
          row: node.row,
          id: node.id,
          parentId: node.parentId,
          depth,
          value: node.value,
          x0: cursor + inset,
          x1: next - inset,
          y0: depth / (maxDepth + 1),
          y1: (depth + 1) / (maxDepth + 1),
        }),
      );
      if (node.children.length > 0) layout(node.children, cursor, next, depth + 1);
      cursor = next;
    }
  };
  layout(roots, 0, 1, 0);
  return Object.freeze(result);
}

function findMaxDepth<Row>(nodes: readonly { children: readonly Row[] }[], depth: number): number {
  let maximum = depth;
  for (const node of nodes) {
    if (node.children.length > 0) {
      maximum = Math.max(
        maximum,
        findMaxDepth(node.children as readonly { children: readonly Row[] }[], depth + 1),
      );
    }
  }
  return maximum;
}

export function validScaleValue(value: unknown): value is ScaleValue {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  return typeof value === "string" || isFiniteNumber(value);
}

export function expressionOperation(
  input: unknown,
): ChannelExpression<unknown, string>["kind"] | null {
  return isChannelExpression(input) ? input.kind : null;
}
