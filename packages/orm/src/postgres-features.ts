import type { TableConstraint } from "./schema";
import type { SchemaSnapshot, SnapshotColumn, SnapshotTable } from "./tooling-impl";

/** Something PostgreSQL holds on a table that a definition cannot declare. */
export interface TableFeature {
  readonly feature: string;
  /** Names the constraint, index or column that has it. */
  readonly meaning: string;
  /** Set when one column carries it, for the report. */
  readonly column?: string;
  /** The columns of this table that the constraint, index or column feature depends on. */
  readonly columns: readonly string[];
  /** Set when the whole table has it and no change to the table is known to be safe. */
  readonly blocks?: boolean;
  /** For a column feature, where a change to the column itself would lose it. */
  readonly onColumn?: boolean;
  /** For a column with its own collation, the collation's qualified name. */
  readonly collation?: string;
  /** The other end of a foreign key. */
  readonly references?: {
    readonly schema: string;
    readonly table: string;
    readonly columns: readonly string[];
  };
  /** The part of the constraint that a definition can declare, and so can take away. */
  readonly declares?:
    | { readonly kind: "primaryKey"; readonly columns: readonly string[] }
    | TableConstraint;
}

/** A relation that a definition cannot declare at all. */
export type UnmanagedRelation =
  | "partitioned table"
  | "partition"
  | "materialized view"
  | "foreign table";

export const BY_HAND =
  "Write this change by hand with `migration create`, and repeat in it what should stay.";

const key = (value: { readonly schema: string; readonly name: string }) =>
  `${value.schema}.${value.name}`;

export function tableLabel(table: { readonly schema: string; readonly name: string }): string {
  return table.schema === "public" ? table.name : key(table);
}

export function describeFeatures(table: SnapshotTable): string {
  return (table.features ?? []).map((entry) => `${entry.feature} (${entry.meaning})`).join(", ");
}

/**
 * Throws before a generated migration would drop, recreate or alter something that the history has
 * and the definition cannot say. `history` keeps PostgreSQL's names; `desired` is the definition
 * as PostgreSQL reads it, with its rename instructions.
 */
export function guardFeatures(history: SchemaSnapshot, desired: SchemaSnapshot): void {
  const target = (schema: string, name: string): SnapshotTable | undefined =>
    desired.tables.find((entry) => entry.schema === schema && entry.name === name) ??
    desired.tables.find((entry) => entry.schema === schema && entry.renamedFrom === name);
  const renamedColumn = (
    before: SnapshotTable,
    after: SnapshotTable,
    name: string,
  ): SnapshotColumn | undefined =>
    after.columns.find((entry) => entry.name === name) ??
    after.columns.find(
      (entry) =>
        entry.renamedFrom === name && !before.columns.some((column) => column.name === entry.name),
    );
  const stop = (action: string, table: SnapshotTable, feature: TableFeature): never => {
    throw new Error(
      `${action} would affect what a definition cannot declare: ${tableLabel(table)} has ${feature.feature} (${feature.meaning}). ${BY_HAND}`,
    );
  };
  /** Stops when a column is gone or has another type, which rebuilds what depends on it. */
  const keep = (
    before: SnapshotTable,
    after: SnapshotTable,
    name: string,
    owner: SnapshotTable,
    feature: TableFeature,
  ) => {
    const old = before.columns.find((entry) => entry.name === name);
    const column = renamedColumn(before, after, name);
    const label = `${tableLabel(before)}.${name}`;
    if (!column) stop(`Dropping ${label}`, owner, feature);
    else if (old && old.dataType !== column.dataType)
      stop(`Changing the type of ${label}`, owner, feature);
    else if (old && feature.onColumn && old.nullable !== column.nullable)
      stop(`Changing the nullability of ${label}`, owner, feature);
  };

  for (const table of history.tables) {
    for (const feature of table.features ?? []) {
      const after = target(table.schema, table.name);
      if (!after) stop(`Dropping table ${tableLabel(table)}`, table, feature);
      if (feature.blocks && shape(table) !== shape(after!))
        stop(`Changing ${tableLabel(table)}`, table, feature);
      for (const name of feature.columns) keep(table, after!, name, table, feature);

      const reference = feature.references;
      const referenced =
        reference &&
        history.tables.find(
          (entry) => entry.schema === reference.schema && entry.name === reference.table,
        );
      let referencedAfter: SnapshotTable | undefined;
      if (referenced) {
        referencedAfter = target(referenced.schema, referenced.name);
        if (!referencedAfter) stop(`Dropping table ${tableLabel(referenced)}`, table, feature);
        for (const name of reference!.columns)
          keep(referenced, referencedAfter!, name, table, feature);
      }

      // A single-column foreign key that the definition declares as well.
      if (referenced && feature.columns.length === 1 && reference!.columns.length === 1) {
        const name = feature.columns[0]!;
        const old = table.columns.find((entry) => entry.name === name)?.reference;
        if (
          old?.schema === reference!.schema &&
          old.table === reference!.table &&
          old.column === reference!.columns[0]
        ) {
          const next = renamedColumn(table, after!, name)!.reference;
          if (
            !next ||
            next.schema !== referencedAfter!.schema ||
            next.table !== referencedAfter!.name ||
            next.column !== renamedColumn(referenced, referencedAfter!, old.column)!.name
          )
            stop(`Changing the foreign key of ${tableLabel(table)}.${name}`, table, feature);
        }
      }

      const declared = feature.declares;
      if (!declared) continue;
      const mapped = (names: readonly string[]) =>
        names.map((name) => renamedColumn(table, after!, name)!.name);
      const dropped = () => stop(`Dropping a constraint of ${tableLabel(table)}`, table, feature);
      if (declared.kind === "primaryKey") {
        const next = after!.columns.filter((column) => column.primaryKey).map(({ name }) => name);
        if (same(mapped(declared.columns).sort(), next.sort())) continue;
        dropped();
      } else if (declared.kind === "unique") {
        const columns = mapped(declared.columns);
        if (
          !after!.constraints.some(
            (entry) => entry.kind === "unique" && same(entry.columns, columns),
          )
        )
          dropped();
      } else {
        // PostgreSQL rewrites expressions on a rename, so the final comparison checks those.
        const renamed =
          after!.name !== table.name ||
          // Any column of the table, so also one that the definition no longer has.
          table.columns.some((column) => {
            const next = renamedColumn(table, after!, column.name)?.name;
            return next !== undefined && next !== column.name;
          });
        if (!renamed && !after!.constraints.some((entry) => unnamed(entry) === unnamed(declared)))
          dropped();
      }
    }
  }

  for (const view of history.views as readonly ViewWithOptions[]) {
    if (view.viewOptions === undefined) continue;
    const next = desired.views.find((entry) => key(entry) === key(view));
    if (!next || (next as ViewWithOptions).query !== view.query)
      throw new Error(
        `Replacing or dropping view ${tableLabel(view)} would lose what a definition cannot declare: its options ${view.viewOptions}. ${BY_HAND}`,
      );
  }
}

export type ViewWithOptions = SchemaSnapshot["views"][number] & {
  readonly query: string;
  readonly viewOptions?: string;
};

function same(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function unnamed(constraint: TableConstraint): string {
  const { name: _name, ...rest } = constraint;
  return JSON.stringify(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
}

/** Everything about a table that a generated migration could change, except its name. */
function shape(table: SnapshotTable): string {
  return JSON.stringify([
    table.columns
      .map((column) => [
        column.name,
        column.dataType,
        column.nullable,
        column.primaryKey,
        column.reference?.column,
      ])
      .sort(),
    table.constraints.map(unnamed).sort(),
  ]);
}
