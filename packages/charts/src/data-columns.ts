import type { SceneExportRow } from "./scene-model";

export interface DataColumn<Row> {
  readonly name: string;
  read(record: SceneExportRow<Row>): unknown;
}

export function rowFields(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return { value };
}

/**
 * Columns for transformed data, shared by the data table and data export. Row fields keep their
 * names and values. A channel is named after itself, or `"<name> (plotted)"` when a row field of
 * that name holds something else. A channel that only repeats that field adds no column.
 */
export function dataColumns<Row>(records: readonly SceneExportRow<Row>[]): DataColumn<Row>[] {
  const fields = new Set<string>();
  const channels = new Set<string>();
  const differing = new Set<string>();
  for (const record of records) {
    for (const name in rowFields(record.row)) fields.add(name);
  }
  for (const record of records) {
    const row = rowFields(record.row);
    for (const [name, value] of Object.entries(record.values)) {
      if (value === undefined) continue;
      channels.add(name);
      if (!sameValue(value, row[name])) differing.add(name);
    }
  }

  const columns: DataColumn<Row>[] = [...fields].map((name) => ({
    name,
    read: (record) => rowFields(record.row)[name],
  }));
  const names = new Set(fields);
  for (const channel of channels) {
    if (fields.has(channel) && !differing.has(channel)) continue;
    let name = channel;
    for (let copy = 1; names.has(name); copy += 1) {
      name = copy === 1 ? `${channel} (plotted)` : `${channel} (plotted ${copy})`;
    }
    names.add(name);
    columns.push({ name, read: (record) => record.values[channel] });
  }
  return columns;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Date && right instanceof Date) return Object.is(+left, +right);
  return Object.is(left, right);
}
