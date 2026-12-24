import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { tsImport } from "tsx/esm/api";
import type { DatabaseAdapter, MigrationLockHolder } from "./adapter";
import type { DatabaseDefinition, DatabaseToolingAdapter } from "./definition";
import { describeHolder } from "./migration-lock";
import type { BundledMigration, MigrationManifest, MigrationPlan } from "./migrations";
import { quoteIdentifier } from "./naming";
import { sqlStructure } from "./placeholders";
import { canonicalQuery, sqliteType } from "./sqlite-structure";
import {
  BY_HAND,
  describeFeatures,
  guardFeatures,
  tableLabel,
  type TableFeature,
  type UnmanagedRelation,
  type ViewWithOptions,
} from "./postgres-features";
import type {
  AnyTable,
  ColumnAst,
  IndexDefinition,
  TableConstraint,
  ViewDefinition,
} from "./schema";

/** Output sink used by {@link runDatabaseCli} for logging and errors. */
export interface DatabaseCliIo {
  log(message?: unknown): void;
  error(message?: unknown): void;
}

/** Options accepted by {@link runDatabaseCli}. */
export interface RunDatabaseCliOptions {
  readonly cwd?: string;
  readonly io?: DatabaseCliIo;
  readonly confirm?: (message: string) => Promise<boolean>;
  /** Receives, once each, what the migrations have that a definition cannot declare. */
  readonly onWarning?: (warning: SchemaWarning) => void;
}

/** Serialized column shape stored in a {@link SchemaSnapshot}. */
export interface SnapshotColumn extends Omit<ColumnAst, "codec" | "references" | "property"> {
  /** Accepted only when reading a legacy snapshot; live definitions cannot declare drops. */
  readonly drop?: boolean;
  readonly property: string;
  readonly reference?: {
    readonly schema: string;
    readonly table: string;
    readonly column: string;
  };
  readonly codec?: string;
}

/** Serialized table shape stored in a {@link SchemaSnapshot}. */
export interface SnapshotTable {
  readonly schema: string;
  readonly name: string;
  readonly renamedFrom?: string;
  /** Accepted only when reading a legacy snapshot; live definitions cannot declare drops. */
  readonly drop?: boolean;
  readonly columns: readonly SnapshotColumn[];
  readonly constraints: readonly TableConstraint[];
  readonly primaryKeyColumns?: readonly string[];
  /** Introspection: further foreign keys on a column that has one. */
  readonly otherReferences?: readonly {
    readonly column: string;
    readonly reference: NonNullable<SnapshotColumn["reference"]>;
  }[];
  /** SQLite introspection: a virtual table, which a definition cannot declare. */
  readonly virtual?: boolean;
  /** SQLite introspection: clauses a definition cannot declare. They are not compared. */
  readonly notes?: readonly TableNote[];
  /** PostgreSQL introspection: what a definition cannot declare. It is not compared. */
  readonly features?: readonly TableFeature[];
  /** PostgreSQL introspection: a relation that a definition cannot declare. */
  readonly unmanaged?: UnmanagedRelation;
}

/** A clause of a table that a definition cannot declare, and what it does. */
export interface TableNote {
  /** Set when the clause belongs to a view and not a table. */
  readonly kind?: "view";
  readonly column?: string;
  readonly feature: string;
  readonly meaning: string;
}

/** A {@link TableNote} about a table of one database's migration history. */
export interface SchemaWarning extends TableNote {
  readonly database: string;
  readonly table: string;
}

/** Point-in-time serialized shape of a database schema, produced by {@link snapshotDefinition}. */
export interface SchemaSnapshot {
  readonly version: 1;
  readonly enums: readonly {
    readonly schema: string;
    readonly name: string;
    readonly values: readonly string[];
  }[];
  readonly tables: readonly SnapshotTable[];
  readonly views: readonly ViewDefinition[];
}

interface LoadedDatabase {
  readonly name: string;
  readonly definition: DatabaseDefinition<Record<string, AnyTable>>;
  readonly databaseDir: string;
  readonly projectRoot: string;
}

interface KeyedSqlDescription {
  readonly key: string;
  readonly source: string;
  readonly parameters: readonly string[];
  readonly columns: readonly {
    readonly name: string;
    readonly dataType: string;
    readonly nullable: boolean;
  }[];
}

const GENERATED_FILE = "generated.ts" as const;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** For comparing snapshots only: the order in which a source builds an object means nothing. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)))
      : entry,
  );
}

function columnSnapshot(property: string, column: AnyTable["$columns"][string]): SnapshotColumn {
  const reference = column.ast.references?.();
  const referenceOwner = reference ? columnOwners.get(reference) : undefined;
  return {
    property,
    name: column.ast.name,
    dataType: column.ast.dataType,
    nullable: column.ast.nullable,
    primaryKey: column.ast.primaryKey,
    unique: column.ast.unique,
    ...(column.ast.default === undefined ? {} : { default: column.ast.default }),
    ...(column.ast.generated === undefined ? {} : { generated: column.ast.generated }),
    ...(reference === undefined
      ? {}
      : {
          reference: {
            schema: referenceOwner?.schema ?? "public",
            table: referenceOwner?.table ?? findOwningTableName(reference) ?? "<unresolved>",
            column: reference.ast.name,
          },
        }),
    ...(column.ast.codec === undefined ? {} : { codec: column.ast.codec.name }),
    ...(column.ast.renamedFrom === undefined ? {} : { renamedFrom: column.ast.renamedFrom }),
    ...(column.ast.convertUsing === undefined ? {} : { convertUsing: column.ast.convertUsing }),
  };
}

const columnOwners = new WeakMap<object, { readonly schema: string; readonly table: string }>();

function findOwningTableName(column: object): string | undefined {
  return columnOwners.get(column)?.table;
}

/** Serializes a live {@link DatabaseDefinition} into a {@link SchemaSnapshot} for diffing/persistence. */
export function snapshotDefinition(
  definition: DatabaseDefinition<
    Record<string, AnyTable>,
    Record<string, import("./registered-query").RegisteredQuery<Record<string, unknown>>>
  >,
): SchemaSnapshot {
  for (const table of Object.values(definition.tables)) {
    for (const column of Object.values(table.$columns)) {
      columnOwners.set(column, { schema: table.$schema, table: table.$name });
    }
  }
  const tables = Object.values(definition.tables)
    .map((table): SnapshotTable => ({
      schema: table.$schema,
      name: table.$name,
      ...(table.$options.renamedFrom === undefined
        ? {}
        : { renamedFrom: table.$options.renamedFrom }),
      columns: Object.entries(table.$columns)
        .map(([property, column]) => columnSnapshot(property, column))
        .sort((left, right) => left.name.localeCompare(right.name)),
      constraints: [...(table.$options.constraints ?? [])].sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      ),
      ...(Object.values(table.$columns).filter((column) => column.ast.primaryKey).length > 1
        ? {
            primaryKeyColumns: Object.values(table.$columns)
              .filter((column) => column.ast.primaryKey)
              .map((column) => column.ast.name),
          }
        : {}),
    }))
    .sort((left, right) =>
      `${left.schema}.${left.name}`.localeCompare(`${right.schema}.${right.name}`),
    );
  return {
    version: 1,
    enums: [...definition.enums]
      .map((entry) => ({
        schema: entry.schema,
        name: entry.name,
        values: [...entry.values],
      }))
      .sort((left, right) =>
        `${left.schema}.${left.name}`.localeCompare(`${right.schema}.${right.name}`),
      ),
    tables,
    views: [...definition.views].sort((left, right) =>
      `${left.schema}.${left.name}`.localeCompare(`${right.schema}.${right.name}`),
    ),
  };
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function qualified(
  schema: string,
  name: string,
  dialect: "postgres" | "sqlite" = "postgres",
): string {
  return dialect === "sqlite"
    ? quoteIdentifier(name)
    : `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
}

function physicalType(dataType: string, dialect: "postgres" | "sqlite"): string {
  if (dialect === "sqlite") return sqliteType(dataType);
  return dataType === "bytes" ? "bytea" : dataType;
}

/** SQLite takes only a single literal or name after `DEFAULT` without parentheses. */
function sqliteDefault(expression: string): string {
  const simple =
    /^(?:'(?:[^']|'')*'|"(?:[^"]|"")*"|[xX]'[0-9a-fA-F]*'|[+-]?[\d.]+(?:[eE][+-]?\d+)?|\w+)$/;
  return simple.test(expression.trim()) ? expression : `(${expression})`;
}

/** Whether a canonical default is a literal, which `ADD COLUMN` needs on a table with rows. */
function constantDefault(expression: string): boolean {
  return /^(?:null|true|false|(?:[+-] )?(?:\d[\w.]*|\.\d+)|x?'(?:[^']|'')*'|"(?:[^"]|"")*")$/i.test(
    expression,
  );
}

/** A column as rendered into the scratch database, which may give it a collation. */
type RenderedColumn = SnapshotColumn & { readonly collation?: string };

function columnSql(column: RenderedColumn, dialect: "postgres" | "sqlite" = "postgres"): string {
  const parts = [quoteIdentifier(column.name), physicalType(column.dataType, dialect)];
  if (column.collation) parts.push(`COLLATE ${column.collation}`);
  if (column.generated) {
    parts.push(`GENERATED ALWAYS AS (${column.generated}) STORED`);
  } else if (column.default) {
    parts.push(`DEFAULT ${dialect === "sqlite" ? sqliteDefault(column.default) : column.default}`);
  }
  if (!column.nullable) parts.push("NOT NULL");
  if (column.primaryKey) parts.push("PRIMARY KEY");
  if (column.unique) parts.push("UNIQUE");
  if (column.reference) {
    parts.push(
      `REFERENCES ${qualified(column.reference.schema, column.reference.table, dialect)} (${quoteIdentifier(column.reference.column)})`,
    );
  }
  return parts.join(" ");
}

function constraintSql(table: SnapshotTable, constraint: TableConstraint): string {
  const name = constraint.name ? `CONSTRAINT ${quoteIdentifier(constraint.name)} ` : "";
  if (constraint.kind === "check") return `${name}CHECK (${constraint.expression})`;
  if (constraint.kind === "unique") {
    return `${name}UNIQUE (${constraint.columns.map(quoteIdentifier).join(", ")})`;
  }
  throw new Error(`Index ${constraint.name ?? "<unnamed>"} is not an inline constraint.`);
}

function indexName(table: SnapshotTable, index: IndexDefinition, position: number): string {
  return index.name ?? `${table.name}_${position + 1}_idx`;
}

function createTableSql(
  table: SnapshotTable,
  dialect: "postgres" | "sqlite" = "postgres",
  deferReferences = false,
): string {
  const inline = table.constraints.filter((entry) => entry.kind !== "index");
  const primary =
    table.primaryKeyColumns ??
    table.columns.filter((column) => column.primaryKey).map((column) => column.name);
  const parts = [
    ...table.columns
      .filter((column) => !column.drop)
      .map((column) => {
        const { reference: _reference, ...withoutReference } = column;
        return columnSql(
          {
            ...(deferReferences ? withoutReference : column),
            ...(primary.length > 1 ? { primaryKey: false } : {}),
          },
          dialect,
        );
      }),
    ...(primary.length > 1 ? [`PRIMARY KEY (${primary.map(quoteIdentifier).join(", ")})`] : []),
    ...inline.map((constraint) => constraintSql(table, constraint)),
  ];
  const statements = [
    `CREATE TABLE ${qualified(table.schema, table.name, dialect)} (\n  ${parts.join(",\n  ")}\n);`,
  ];
  table.constraints
    .filter((entry): entry is IndexDefinition => entry.kind === "index")
    .forEach((index, position) => {
      statements.push(
        `CREATE${index.unique ? " UNIQUE" : ""} INDEX ${quoteIdentifier(indexName(table, index, position))} ON ${qualified(table.schema, table.name, dialect)}${index.method && dialect === "postgres" ? ` USING ${index.method}` : ""} (${index.expressions.join(", ")})${index.where ? ` WHERE ${index.where}` : ""};`,
      );
    });
  return statements.join("\n");
}

function activeSnapshot(snapshot: SchemaSnapshot): SchemaSnapshot {
  return {
    ...snapshot,
    tables: snapshot.tables
      .filter((table) => !table.drop)
      .map((table) => ({
        ...table,
        columns: table.columns.filter((column) => !column.drop),
      })),
  };
}

function foreignKeysSql(table: SnapshotTable): string[] {
  return table.columns
    .filter((column) => !column.drop && column.reference)
    .map((column) => {
      const reference = column.reference!;
      return `ALTER TABLE ${qualified(table.schema, table.name)} ADD FOREIGN KEY (${quoteIdentifier(column.name)}) REFERENCES ${qualified(reference.schema, reference.table)} (${quoteIdentifier(reference.column)});`;
    });
}

/**
 * Comments and strings, which name nothing, then quoted names, words and punctuation. SQLite
 * quotes any name in brackets. PostgreSQL opens arrays with them, whose strings may hold a `]`.
 */
function viewTokens(bracketed: RegExp): RegExp {
  const parts = [
    /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"((?:[^"]|"")*)"|`((?:[^`]|``)*)`/,
    bracketed,
    /([A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)|([(),.])|\S/,
  ];
  return new RegExp(parts.map((part) => part.source).join("|"), "g");
}
const VIEW_TOKENS = {
  sqlite: viewTokens(/\[([^\]()]*)\]/),
  postgres: viewTokens(/\[([^\]()'"]*)\]/),
};
/** The words that end a `FROM` list, after which a comma no longer introduces a relation. */
const AFTER_FROM = new Set(
  "select where group having order limit offset window union except intersect returning".split(" "),
);

/** The functions that take `FROM` between their arguments. */
const TAKES_FROM = new Set(["extract", "overlay", "substring", "trim"]);
/** The words that may stand before a relation's name. */
const SKIPPED = new Set(["only", "lateral"]);

/**
 * The names a view's query reads as relations: those after `FROM`, `JOIN`, a comma in a `FROM`
 * list or `IN`, in the query and its subqueries. A column or alias of the same name is not one.
 */
function relationsIn(query: string, dialect: "postgres" | "sqlite"): Set<string> {
  const tokens = [...query.matchAll(VIEW_TOKENS[dialect])].filter(
    (match) => !/^(?:--|\/\*|')/.test(match[0]),
  );
  const names = new Set<string>();
  // One level per open parenthesis: whether a relation comes next, and whether in a `FROM` list.
  let level = { expects: false, inFrom: false, arguments: false };
  const outer: (typeof level)[] = [];
  tokens.forEach(([token, double, backtick, bracket, word], index) => {
    const quoted = double ?? backtick ?? bracket;
    const previous = tokens[index - 1]?.[0].toLowerCase() ?? "";
    const keyword = word?.toLowerCase();
    const next = tokens[index + 1]?.[0];
    if (token === "(") {
      outer.push(level);
      // Parentheses in a `FROM` list hold a join or a subquery.
      const list = level.expects && level.inFrom;
      level = { expects: list, inFrom: list, arguments: TAKES_FROM.has(previous) };
    } else if (token === ")") {
      level = { ...(outer.pop() ?? level), expects: false };
    } else if (keyword === "from" || keyword === "join") {
      // Neither the `FROM` of a function's arguments nor of `IS DISTINCT FROM` names a relation.
      if (!level.arguments && previous !== "distinct")
        level = { expects: true, inFrom: true, arguments: false };
    } else if (keyword === "in") {
      level.expects = next !== "(";
    } else if (token === ",") {
      level.expects = level.inFrom;
    } else if (keyword !== undefined && AFTER_FROM.has(keyword)) {
      level = { expects: false, inFrom: false, arguments: false };
    } else if (token !== ".") {
      // Before a `.` is the schema, and before a `(` a function.
      if (level.expects && next !== "." && next !== "(" && !SKIPPED.has(keyword ?? "")) {
        const name = (quoted ?? word)?.toLowerCase();
        if (name !== undefined) names.add(name);
      }
      if (next !== "." && !SKIPPED.has(keyword ?? "")) level.expects = false;
    }
  });
  return names;
}

/**
 * Orders views so that each comes after those it reads. Views that seem to read each other
 * cannot all be right, so they are then left as they were.
 */
function dependencyOrder<V extends SchemaSnapshot["views"][number]>(
  views: readonly V[],
  dialect: "postgres" | "sqlite",
): V[] {
  const ordered: V[] = [];
  const state = new Map<V, "visiting" | "done">();
  let cycle = false;
  const visit = (view: V) => {
    if (state.get(view) === "visiting") cycle = true;
    if (state.has(view)) return;
    state.set(view, "visiting");
    const names = relationsIn(view.query, dialect);
    for (const other of views)
      if (other !== view && names.has(other.name.toLowerCase())) visit(other);
    state.set(view, "done");
    ordered.push(view);
  };
  views.forEach(visit);
  return cycle ? [...views] : ordered;
}

function renderInitialSchema(
  snapshot: SchemaSnapshot,
  dialect: "postgres" | "sqlite" = "postgres",
): string {
  const statements: string[] = [];
  const schemas = new Set([
    ...snapshot.enums.map((entry) => entry.schema),
    ...snapshot.tables.map((entry) => entry.schema),
    ...snapshot.views.map((entry) => entry.schema),
  ]);
  for (const schema of [...schemas].sort()) {
    if (dialect === "postgres" && schema !== "public")
      statements.push(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schema)};`);
  }
  for (const value of snapshot.enums) {
    statements.push(
      `CREATE TYPE ${qualified(value.schema, value.name, dialect)} AS ENUM (${value.values.map(sqlString).join(", ")});`,
    );
  }
  for (const table of snapshot.tables.filter((entry) => !entry.drop)) {
    statements.push(createTableSql(table, dialect, dialect === "postgres"));
  }
  if (dialect === "postgres") {
    for (const table of snapshot.tables.filter((entry) => !entry.drop)) {
      statements.push(...foreignKeysSql(table));
    }
  }
  for (const view of dependencyOrder(snapshot.views, dialect)) {
    statements.push(`CREATE VIEW ${qualified(view.schema, view.name, dialect)} AS\n${view.query};`);
  }
  return statements.length === 0 ? "" : `${statements.join("\n\n")}\n`;
}

function byName<T extends { readonly schema: string; readonly name: string }>(
  values: readonly T[],
): Map<string, T> {
  return new Map(values.map((value) => [`${value.schema}.${value.name}`, value]));
}

/** A foreign key's target under its new names: PostgreSQL carries the key through a rename. */
function renamedReference(
  reference: NonNullable<SnapshotColumn["reference"]>,
  desired: SchemaSnapshot,
): NonNullable<SnapshotColumn["reference"]> {
  const inSchema = desired.tables.filter((table) => table.schema === reference.schema);
  const table =
    inSchema.find((entry) => entry.renamedFrom === reference.table) ??
    inSchema.find((entry) => entry.name === reference.table);
  const column = table?.columns.find((entry) => entry.renamedFrom === reference.column);
  return {
    schema: reference.schema,
    table: table?.name ?? reference.table,
    column: column?.name ?? reference.column,
  };
}

/**
 * Generates a migration's SQL by diffing a `current` schema snapshot against a `desired` one
 * (an empty `current` produces the full initial-schema SQL instead of a diff). New objects are
 * written from `source`, which holds them as declared when `desiredInput` was introspected.
 */
export function diffSnapshots(
  current: SchemaSnapshot,
  desiredInput: SchemaSnapshot,
  dialect: "postgres" | "sqlite" = "postgres",
  source: SchemaSnapshot = desiredInput,
): string {
  const desired = activeSnapshot(desiredInput);
  if (current.tables.length === 0 && current.enums.length === 0 && current.views.length === 0) {
    return renderInitialSchema(activeSnapshot(source), dialect);
  }
  const sourceTables = byName(activeSnapshot(source).tables);
  const sourceViews = byName(source.views);
  const written = (table: SnapshotTable) => sourceTables.get(`${table.schema}.${table.name}`)!;
  const statements: string[] = [];
  if (dialect === "postgres") {
    const schemas = new Set(
      [...desired.enums, ...desired.tables, ...desired.views].map((entry) => entry.schema),
    );
    const existingSchemas = new Set(
      [...current.enums, ...current.tables, ...current.views].map((entry) => entry.schema),
    );
    for (const schema of [...schemas].sort())
      if (schema !== "public" && !existingSchemas.has(schema))
        statements.push(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schema)};`);
  }
  const currentEnums = byName(current.enums);
  const desiredEnums = byName(desired.enums);
  for (const value of desired.enums) {
    const existing = currentEnums.get(`${value.schema}.${value.name}`);
    if (!existing) {
      statements.push(
        `CREATE TYPE ${qualified(value.schema, value.name, dialect)} AS ENUM (${value.values.map(sqlString).join(", ")});`,
      );
      continue;
    }
    if (
      existing.values.some((entry, index) => value.values[index] !== entry) ||
      value.values.length < existing.values.length
    ) {
      throw new Error(`Enum ${value.name} removes or reorders values; use a manual migration.`);
    }
    for (const added of value.values.slice(existing.values.length)) {
      statements.push(
        `ALTER TYPE ${qualified(value.schema, value.name, dialect)} ADD VALUE ${sqlString(added)};`,
      );
    }
  }
  for (const value of current.enums) {
    if (!desiredEnums.has(`${value.schema}.${value.name}`)) {
      throw new Error(`Dropping enum ${value.name} requires an explicit manual migration.`);
    }
  }

  const currentTables = byName(current.tables);
  const desiredTables = byName(desired.tables);
  const newTables = desired.tables.filter(
    (table) => !currentTables.has(`${table.schema}.${table.name}`) && !table.renamedFrom,
  );
  const foreignKeys: string[] = [];
  for (const table of newTables) {
    statements.push(createTableSql(written(table), dialect, dialect === "postgres"));
    if (dialect === "postgres") foreignKeys.push(...foreignKeysSql(written(table)));
  }
  for (const table of desired.tables) {
    const declaredTable = desiredInput.tables.find(
      (entry) => entry.schema === table.schema && entry.name === table.name,
    )!;
    let existing = currentTables.get(`${table.schema}.${table.name}`);
    if (!existing && table.renamedFrom) {
      existing = currentTables.get(`${table.schema}.${table.renamedFrom}`);
      if (!existing) throw new Error(`renamedFrom table ${table.renamedFrom} does not exist.`);
      statements.push(
        `ALTER TABLE ${qualified(table.schema, table.renamedFrom, dialect)} RENAME TO ${quoteIdentifier(table.name)};`,
      );
    }
    if (!existing) {
      continue;
    }
    const existingColumns = new Map(existing.columns.map((column) => [column.name, column]));
    const desiredColumns = new Map(table.columns.map((column) => [column.name, column]));
    for (const column of table.columns) {
      let old = existingColumns.get(column.name);
      if (!old && column.renamedFrom) {
        old = existingColumns.get(column.renamedFrom);
        if (!old) {
          throw new Error(
            `${table.name}.${column.property} renamedFrom ${column.renamedFrom} does not exist.`,
          );
        }
        statements.push(
          `ALTER TABLE ${qualified(table.schema, table.name, dialect)} RENAME COLUMN ${quoteIdentifier(column.renamedFrom)} TO ${quoteIdentifier(column.name)};`,
        );
      }
      if (!old) {
        if (!column.nullable && column.default === undefined && column.generated === undefined) {
          throw new Error(
            `Adding required column ${table.name}.${column.name} needs a default or manual migration.`,
          );
        }
        if (dialect === "sqlite") {
          const reason =
            column.generated !== undefined
              ? "a stored generated column"
              : column.default !== undefined && !constantDefault(column.default)
                ? "a default that is not a constant"
                : undefined;
          if (reason)
            throw new Error(
              `Adding ${table.name}.${column.name} with ${reason} requires a reviewed SQLite table rebuild or manual migration.`,
            );
        }
        const added = written(table).columns.find((entry) => entry.name === column.name)!;
        const { reference: _reference, ...withoutReference } = added;
        statements.push(
          `ALTER TABLE ${qualified(table.schema, table.name, dialect)} ADD COLUMN ${columnSql(dialect === "postgres" ? withoutReference : added, dialect)};`,
        );
        if (dialect === "postgres" && added.reference)
          foreignKeys.push(...foreignKeysSql({ ...table, columns: [added] }));
        continue;
      }
      const alter = `ALTER TABLE ${qualified(table.schema, table.name, dialect)} ALTER COLUMN ${quoteIdentifier(column.name)}`;
      // A sequence default is named after its column, which a definition cannot choose.
      const redefault =
        dialect === "postgres" &&
        old.default !== column.default &&
        !/\bnextval\(/i.test(`${old.default} ${column.default}`);
      // Before a type change, which may have no cast for the old default.
      if (redefault && old.default !== undefined)
        if (column.default === undefined || old.dataType !== column.dataType)
          statements.push(`${alter} DROP DEFAULT;`);
      if (old.dataType !== column.dataType) {
        if (dialect === "sqlite") {
          throw new Error(
            `Changing ${table.name}.${column.name} requires a reviewed SQLite table rebuild or manual migration.`,
          );
        }
        if (!column.convertUsing) {
          throw new Error(
            `Changing ${table.name}.${column.name} from ${old.dataType} to ${column.dataType} requires convertUsing or a manual migration.`,
          );
        }
        statements.push(
          `${alter} TYPE ${physicalType(column.dataType, dialect)} USING ${column.convertUsing};`,
        );
      }
      if (redefault && column.default !== undefined)
        statements.push(`${alter} SET DEFAULT ${column.default};`);
      if (dialect === "postgres") {
        const before = old.reference && renamedReference(old.reference, desired);
        if (canonicalJson(before) !== canonicalJson(column.reference)) {
          if (before)
            throw new Error(
              `Changing or removing the foreign key on ${table.name}.${column.name} requires a manual migration.`,
            );
          foreignKeys.push(...foreignKeysSql({ ...table, columns: [column] }));
        }
      }
      if (old.nullable && !column.nullable) {
        throw new Error(
          `Making ${table.name}.${column.name} required is ambiguous; use a manual data migration.`,
        );
      }
      if (!old.nullable && column.nullable) {
        if (dialect === "sqlite") {
          throw new Error(
            `Changing ${table.name}.${column.name} nullability requires a reviewed SQLite table rebuild or manual migration.`,
          );
        }
        statements.push(`${alter} DROP NOT NULL;`);
      }
    }
    for (const old of existing.columns) {
      if (!desiredColumns.has(old.name)) {
        const renamed = declaredTable.columns.some((column) => column.renamedFrom === old.name);
        if (renamed) continue;
        throw new Error(
          `Dropping ${table.name}.${old.name} requires an explicit manual migration.`,
        );
      }
    }
    const renamed = table.renamedFrom || table.columns.some((column) => column.renamedFrom);
    if (!renamed && JSON.stringify(existing.constraints) !== JSON.stringify(table.constraints)) {
      throw new Error(
        `Changing constraints or indexes on ${table.name} requires a manual migration. Differences: ${constraintDifferences(table.name, existing.constraints, table.constraints).join("; ")}. ${HAND_ORDER}`,
      );
    }
  }
  statements.push(...foreignKeys);
  for (const table of current.tables) {
    if (desiredTables.has(`${table.schema}.${table.name}`)) continue;
    const renamed = desiredInput.tables.some(
      (candidate) => candidate.schema === table.schema && candidate.renamedFrom === table.name,
    );
    if (renamed) continue;
    throw new Error(`Dropping table ${table.name} requires an explicit manual migration.`);
  }

  const currentViews = byName(current.views);
  const desiredViews = byName(desired.views);
  for (const view of dependencyOrder(desired.views, dialect)) {
    const old = currentViews.get(`${view.schema}.${view.name}`);
    if (!old)
      statements.push(
        `CREATE VIEW ${qualified(view.schema, view.name, dialect)} AS\n${sourceViews.get(`${view.schema}.${view.name}`)!.query};`,
      );
    else if (old.query !== view.query) {
      if (dialect === "sqlite") {
        throw new Error(`Changing view ${view.name} requires an explicit SQLite manual migration.`);
      }
      statements.push(
        `CREATE OR REPLACE VIEW ${qualified(view.schema, view.name, dialect)} AS\n${view.query};`,
      );
    }
  }
  for (const view of current.views) {
    if (!desiredViews.has(`${view.schema}.${view.name}`)) {
      throw new Error(`Dropping view ${view.name} requires a manual migration.`);
    }
  }
  return statements.length === 0 ? "" : `${statements.join("\n\n")}\n`;
}

function parseMigration(content: string, file: string): BundledMigration {
  const id = /^-- askr:id ([A-Z0-9]+)$/m.exec(content)?.[1];
  const parentValue = /^-- askr:parent (.+)$/m.exec(content)?.[1];
  const transactionalValue = /^-- askr:transactional (true|false)$/m.exec(content)?.[1];
  const risk = /^-- askr:risk (safe|review|destructive)$/m.exec(content)?.[1] as
    | BundledMigration["risk"]
    | undefined;
  if (!id || parentValue === undefined || !transactionalValue) {
    throw new Error(`Migration ${file} is missing required askr headers.`);
  }
  if (!file.startsWith(`${id}.`))
    throw new Error(`Migration file ${file} does not match id ${id}.`);
  return {
    id,
    parent: parentValue === "none" ? null : parentValue,
    // Line endings depend on the checkout, so they are not part of the checksum.
    checksum: sha256(content.replaceAll("\r\n", "\n")),
    sql: content,
    transactional: transactionalValue === "true",
    ...(risk === undefined ? {} : { risk }),
  };
}

async function readMigrations(databaseDir: string): Promise<MigrationManifest> {
  const directory = path.join(databaseDir, "migrations");
  const entries = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const migrations = await Promise.all(
    entries
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .map(async (file) =>
        parseMigration(await fs.readFile(path.join(directory, file), "utf8"), file),
      ),
  );
  let parent: string | null = null;
  for (const migration of migrations) {
    if (migration.parent !== parent) {
      throw new Error(
        `Migration ${migration.id} has parent ${migration.parent ?? "none"}; expected ${parent ?? "none"}.`,
      );
    }
    parent = migration.id;
  }
  return { migrations };
}

const ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeBase32(value: bigint, length: number): string {
  let output = "";
  for (let index = 0; index < length; index += 1) {
    output = ULID_ALPHABET[Number(value & 31n)] + output;
    value >>= 5n;
  }
  return output;
}

function ulid(): string {
  const time = encodeBase32(BigInt(Date.now()), 10);
  const random = BigInt(`0x${randomBytes(10).toString("hex")}`);
  return `${time}${encodeBase32(random, 16)}`;
}

async function findDatabaseEntry(
  start: string,
): Promise<{ projectRoot: string; databaseDir: string }> {
  let current = path.resolve(start);
  while (true) {
    for (const relative of [
      ["database", "index.ts"],
      ["src", "database", "index.ts"],
    ]) {
      const candidate = path.join(current, ...relative);
      if (await fs.stat(candidate).catch(() => null)) {
        return { projectRoot: current, databaseDir: path.dirname(candidate) };
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(
        "No database/index.ts found. Run this command from an Askr database project.",
      );
    }
    current = parent;
  }
}

async function loadDatabases(cwd: string): Promise<{
  readonly all: readonly LoadedDatabase[];
  readonly projectRoot: string;
}> {
  const location = await findDatabaseEntry(cwd);
  const module = (await tsImport(pathToFileURL(path.join(location.databaseDir, "index.ts")).href, {
    parentURL: pathToFileURL(location.projectRoot).href,
  })) as Record<string, unknown>;
  const exported = module.default ?? module.database;
  if (!exported || typeof exported !== "object") {
    throw new Error("database/index.ts must export a defineDatabase(...) definition.");
  }
  if ((exported as { kind?: string }).kind !== "database") {
    throw new Error("Unsupported database root export.");
  }
  return {
    projectRoot: location.projectRoot,
    all: [
      {
        name: "default",
        definition: exported as DatabaseDefinition<Record<string, AnyTable>>,
        databaseDir: location.databaseDir,
        projectRoot: location.projectRoot,
      },
    ],
  };
}

function selectDatabases(
  loaded: Awaited<ReturnType<typeof loadDatabases>>,
  name: string | undefined,
  all: boolean,
  migrationCommand: boolean,
): readonly LoadedDatabase[] {
  if (all) return loaded.all;
  if (name) {
    const selected = loaded.all.find((entry) => entry.name === name);
    if (!selected) throw new Error(`Unknown database ${name}.`);
    return [selected];
  }
  if (loaded.all.length === 1 && !migrationCommand) return loaded.all;
  if (loaded.all.length === 1 && loaded.all[0]?.name === "default") return loaded.all;
  throw new Error(
    migrationCommand
      ? "Migration commands require --database <name> or explicit --all."
      : "Multiple databases are configured; pass --database <name>.",
  );
}

async function describeRegisteredQueries(
  definition: DatabaseDefinition<
    Record<string, AnyTable>,
    Record<string, import("./registered-query").RegisteredQuery<Record<string, unknown>>>
  >,
  scratch: DatabaseToolingAdapter,
): Promise<readonly KeyedSqlDescription[]> {
  const descriptions: KeyedSqlDescription[] = [];
  const keys = new Set<string>();
  for (const query of Object.values(definition.queries)) {
    if (keys.has(query.key)) throw new Error(`Duplicate registered query key ${query.key}.`);
    keys.add(query.key);
    const parameters = [...query.parameters];
    const compiled = query.compile(Object.fromEntries(parameters.map((name) => [name, null])));
    const described = await scratch.describe(compiled.text, parameters);
    const columnNames = new Set<string>();
    for (const column of described.columns) {
      if (columnNames.has(column.name))
        throw new Error(
          `Registered query ${query.key} has duplicate output column ${column.name}; give each result column an explicit unique alias.`,
        );
      columnNames.add(column.name);
    }
    descriptions.push({
      key: query.key,
      source: compiled.text,
      parameters,
      columns: described.columns,
    });
  }
  return descriptions.sort((left, right) => left.key.localeCompare(right.key));
}

function tsType(dataType: string, nullable: boolean, dialect: "postgres" | "sqlite"): string {
  // SQLite declarations describe affinity, not enforced storage classes. Registered
  // queries return node:sqlite values unchanged, with bigint reads disabled.
  if (dialect === "sqlite") {
    const base = "number | string | Uint8Array";
    return nullable ? `${base} | null` : base;
  }
  const normalized = dataType.toLowerCase();
  const base =
    normalized === "boolean"
      ? "boolean"
      : /^(?:smallint|integer|real|double precision)$/.test(normalized)
        ? "number"
        : normalized === "bigint" || normalized.startsWith("numeric")
          ? "string"
          : normalized === "bytea"
            ? "Uint8Array"
            : /^(?:date|timestamp(?:\(\d+\))? (?:with|without) time zone)$/.test(normalized)
              ? "Date"
              : /^(?:json|jsonb)$/.test(normalized)
                ? "unknown"
                : /^(?:text|uuid|character(?: varying)?(?:\(\d+\))?|time(?:\(\d+\))? (?:with|without) time zone)$/.test(
                      normalized,
                    )
                  ? "string"
                  : "unknown";
  return nullable ? `${base} | null` : base;
}

function renderQueries(
  descriptions: readonly KeyedSqlDescription[],
  dialect: "postgres" | "sqlite",
): string {
  const lines = ["export interface GeneratedDatabaseQueries {"];
  for (const query of descriptions) {
    lines.push(`  readonly ${JSON.stringify(query.key)}: {`);
    lines.push("    readonly parameters: {");
    for (const parameter of new Set(query.parameters))
      lines.push(`      readonly ${JSON.stringify(parameter)}: unknown;`);
    lines.push("    };", "    readonly row: {");
    for (const column of query.columns) {
      lines.push(
        `      readonly ${JSON.stringify(column.name)}: ${tsType(column.dataType, column.nullable, dialect)};`,
      );
    }
    lines.push("    };", "  };");
  }
  lines.push("}", "");
  return lines.join("\n");
}

function generatedArtifacts(
  database: LoadedDatabase,
  snapshot: SchemaSnapshot,
  descriptions: readonly KeyedSqlDescription[],
  manifest: MigrationManifest,
): string {
  const identity = sha256(stableJson(activeSnapshot(snapshot)));
  return [
    "// Generated by @askrjs/orm. Do not edit.",
    'import type { GeneratedDatabaseArtifact } from "@askrjs/orm";',
    "",
    renderQueries(descriptions, database.definition.dialect).trimEnd(),
    "",
    `export const generated = ${JSON.stringify({ schemaIdentity: identity, manifest, queries: Object.fromEntries(descriptions.map((query) => [query.key, { parameters: query.parameters, columns: query.columns }])) }, null, 2)} as const satisfies GeneratedDatabaseArtifact;`,
    "",
  ].join("\n");
}

/**
 * The identity a command compares its own connection with. The other database need not be
 * configured: then nothing can collide with it, and reading its identity throws.
 */
function configuredIdentity(read: () => string | undefined): string | undefined {
  try {
    return read() || undefined;
  } catch {
    return undefined;
  }
}

async function replay(database: LoadedDatabase): Promise<{
  readonly scratch: DatabaseToolingAdapter;
  readonly manifest: MigrationManifest;
  readonly current: SchemaSnapshot;
}> {
  const scratch = await database.definition.scratch();
  if (scratch.identity === configuredIdentity(() => database.definition.targetIdentity)) {
    await scratch.close?.();
    throw new Error("Scratch and target database identities are equal; refusing to reset target.");
  }
  if (
    database.definition.scratchIdentity &&
    scratch.identity !== database.definition.scratchIdentity
  ) {
    await scratch.close?.();
    throw new Error("Scratch adapter identity does not match configured scratchIdentity.");
  }
  try {
    const manifest = await readMigrations(database.databaseDir);
    await scratch.reset();
    for (const migration of manifest.migrations) await scratch.execute(migration.sql);
    const current = (await scratch.introspect()) as SchemaSnapshot;
    if (!current || current.version !== 1 || !Array.isArray(current.tables)) {
      throw new Error("Scratch introspection did not return an Askr SchemaSnapshot.");
    }
    return { scratch, manifest, current };
  } catch (error) {
    await scratch.close?.();
    throw error;
  }
}

async function writeArtifacts(
  database: LoadedDatabase,
  artifacts: ReturnType<typeof generatedArtifacts>,
): Promise<void> {
  await fs.writeFile(path.join(database.databaseDir, GENERATED_FILE), artifacts, "utf8");
}

/** SQLite has no schemas, so a declared one cannot make a difference. */
function comparable(database: LoadedDatabase, declared: SchemaSnapshot): SchemaSnapshot {
  if (database.definition.dialect !== "sqlite") return declared;
  return {
    ...declared,
    tables: declared.tables.map((table) => ({
      ...table,
      schema: "public",
      columns: table.columns.map((column) =>
        column.reference
          ? { ...column, reference: { ...column.reference, schema: "public" } }
          : column,
      ),
    })),
    views: declared.views.map((view) => ({ ...view, schema: "public" })),
  };
}

/** Adds the declared rename and conversion instructions to an introspected schema. */
function withIntent(physical: SchemaSnapshot, declared: SchemaSnapshot): SchemaSnapshot {
  return {
    ...physical,
    tables: physical.tables.map((table) => {
      const definition = declared.tables.find(
        (entry) => entry.name === table.name && entry.schema === table.schema,
      )!;
      return {
        ...table,
        ...(definition.renamedFrom ? { renamedFrom: definition.renamedFrom } : {}),
        columns: table.columns.map((column) => {
          const original = definition.columns.find((entry) => entry.name === column.name)!;
          return {
            ...column,
            ...(original.renamedFrom ? { renamedFrom: original.renamedFrom } : {}),
            ...(original.convertUsing ? { convertUsing: original.convertUsing } : {}),
          };
        }),
      };
    }),
  };
}

/** The declaration as SQLite reports it: rendered into an empty scratch database. */
async function sqlitePhysicalSnapshot(
  scratch: DatabaseToolingAdapter,
  manifest: MigrationManifest,
  declared: SchemaSnapshot,
): Promise<SchemaSnapshot> {
  await scratch.reset();
  await scratch.execute(renderInitialSchema(activeSnapshot(declared), "sqlite"));
  const physical = (await scratch.introspect()) as SchemaSnapshot;
  await scratch.reset();
  for (const migration of manifest.migrations) await scratch.execute(migration.sql);
  return withIntent(physical, declared);
}

/** How to change something by hand: `migration create` checks the definition against the history. */
const HAND_ORDER =
  "To change it by hand, run `migration create` while the definition still matches the migrations, write the SQL, then change the definition and run `generate`.";

/** A declared type as PostgreSQL names it in a history, where `public` is on the search path. */
function historyTypeName(dataType: string): string {
  const name = dataType.replace(/^(?:public|"public"|pg_catalog)\./i, "");
  return name.includes('"') ? name : name.toLowerCase();
}

const TEXT_TYPE =
  /^(?:text|citext|name|(?:character(?: varying)?|varchar|char|bpchar)(?: ?\([^)]*\))?)(?:\[\])*$/i;

/**
 * The declaration on columns collated as the history has them. A definition cannot declare a
 * column's collation, and PostgreSQL writes an index key's collation only where it differs from
 * the column's, so without this some indexes could not be declared at all.
 */
function withHistoryCollations(declared: SchemaSnapshot, history: SchemaSnapshot): SchemaSnapshot {
  return {
    ...declared,
    tables: declared.tables.map((table) => {
      const old =
        history.tables.find(
          (entry) => entry.schema === table.schema && entry.name === table.name,
        ) ??
        history.tables.find(
          (entry) => entry.schema === table.schema && entry.name === table.renamedFrom,
        );
      return {
        ...table,
        columns: table.columns.map((column) => {
          const name = old?.columns.some((entry) => entry.name === column.name)
            ? column.name
            : column.renamedFrom;
          const collation = old?.features?.find(
            (feature) => feature.column === name && feature.collation !== undefined,
          )?.collation;
          const type = old?.columns.find((entry) => entry.name === name)?.dataType;
          const wanted = historyTypeName(column.dataType);
          // A column that changes to a type without collations must still be created.
          return collation && (wanted === type || TEXT_TYPE.test(wanted))
            ? { ...column, collation }
            : column;
        }),
      };
    }),
  };
}

/** Let the database normalize types/expressions; PostgreSQL rolls back its probe DDL. */
async function desiredPhysicalSnapshot(
  database: LoadedDatabase,
  { scratch, manifest, current }: Awaited<ReturnType<typeof replay>>,
  declared: SchemaSnapshot,
): Promise<SchemaSnapshot> {
  if (database.definition.dialect === "sqlite")
    return sqlitePhysicalSnapshot(scratch, manifest, declared);
  if (database.definition.dialect !== "postgres") return declared;
  for (const table of current.tables) {
    if (!table.unmanaged || table.unmanaged === "partitioned table") continue;
    const taken = [...declared.tables, ...declared.views].some(
      (entry) => entry.schema === table.schema && entry.name === table.name,
    );
    if (taken)
      throw new Error(
        `${tableLabel(table)} is a ${table.unmanaged} in the migrations, which a definition cannot declare. Remove it from the definition, or change it by hand with \`migration create\`.`,
      );
  }
  await scratch.execute("BEGIN");
  let failed = false;
  let primaryError: unknown;
  let result: SchemaSnapshot | undefined;
  try {
    for (const view of current.views)
      await scratch.execute(`DROP VIEW IF EXISTS ${qualified(view.schema, view.name)} CASCADE`);
    for (const table of current.tables.filter(
      (entry) => !entry.unmanaged || entry.unmanaged === "partitioned table",
    ))
      await scratch.execute(`DROP TABLE IF EXISTS ${qualified(table.schema, table.name)} CASCADE`);
    for (const value of current.enums)
      await scratch.execute(`DROP TYPE IF EXISTS ${qualified(value.schema, value.name)} CASCADE`);
    await scratch.execute(
      renderInitialSchema(withHistoryCollations(activeSnapshot(declared), current), "postgres"),
    );
    const physical = (await scratch.introspect()) as SchemaSnapshot;
    // A materialized view that reads no table outlives the drops above.
    result = withIntent(
      { ...physical, tables: physical.tables.filter((table) => !table.unmanaged) },
      declared,
    );
  } catch (error) {
    failed = true;
    primaryError = error;
  }
  try {
    await scratch.execute("ROLLBACK");
  } catch (error) {
    if (!failed) {
      failed = true;
      primaryError = error;
    }
  }
  if (failed) throw primaryError;
  return result!;
}

/**
 * Reads a history the way its definition can say it. Where the history has more than the
 * definition could hold, the part it declares is compared and the rest becomes a note.
 */
function settle(snapshot: SchemaSnapshot, declared: SchemaSnapshot): SchemaSnapshot {
  const find = (table: SnapshotTable) =>
    declared.tables.find(
      (entry) =>
        entry.schema === table.schema &&
        (entry.name === table.name || entry.renamedFrom === table.name),
    );
  // A definition that leaves a partitioned table out cannot declare a foreign key to it.
  const hidden = snapshot.tables.filter((table) => table.unmanaged && !find(table));
  const visible = (reference: SnapshotColumn["reference"]) =>
    reference &&
    !hidden.some((table) => table.schema === reference.schema && table.name === reference.table);
  const withoutHidden = (table: SnapshotTable): SnapshotTable => {
    if (hidden.length === 0) return table;
    const others = (table.otherReferences ?? []).filter((other) => visible(other.reference));
    const columns = table.columns.map((column): SnapshotColumn => {
      if (!column.reference || visible(column.reference)) return column;
      const { reference: _hidden, ...plain } = column;
      const next = others.findIndex((other) => other.column === column.name);
      return next < 0 ? plain : { ...plain, reference: others.splice(next, 1)[0]!.reference };
    });
    const { otherReferences: _others, ...rest } = table;
    return { ...rest, columns, ...(others.length > 0 ? { otherReferences: others } : {}) };
  };
  return {
    ...snapshot,
    tables: snapshot.tables
      .filter((table) => (!table.virtual && !table.unmanaged) || find(table))
      .map((entry) => {
        const table = withoutHidden(entry);
        const { otherReferences, ...rest } = table;
        if (!otherReferences) return rest;
        const notes = [...(table.notes ?? [])];
        const columns = table.columns.map((column) => {
          const others = otherReferences.filter((other) => other.column === column.name);
          if (others.length === 0) return column;
          const wanted = canonicalJson(
            find(table)?.columns.find((entry) => entry.name === column.name)?.reference,
          );
          const all = [column.reference!, ...others.map((other) => other.reference)];
          const chosen = all.find((entry) => canonicalJson(entry) === wanted) ?? all[0]!;
          // PostgreSQL reports these as features, which name their constraints.
          const unreported = table.features ? [] : all.filter((candidate) => candidate !== chosen);
          for (const entry of unreported) {
            notes.push({
              column: column.name,
              feature: "SECOND FOREIGN KEY",
              meaning: `it also references ${entry.table} (${entry.column})`,
            });
          }
          return { ...column, reference: chosen };
        });
        return { ...rest, columns, notes };
      }),
    views: snapshot.views.map((view) => {
      const { columnList, ...rest } = view as HistoryView;
      if (columnList === undefined) return view;
      const entry = declared.views.find((candidate) => candidate.name === view.name);
      const same =
        entry && canonicalQuery((entry as { readonly query: string }).query) === rest.query;
      // The list stays part of the query unless the definition declares the rest of it as is.
      return same
        ? { ...rest, note: `it names its columns ${columnList}` }
        : { ...rest, query: `${columnList} as ${rest.query}` };
    }),
  };
}

/** A view of a SQLite history, with what a definition has no way to say about it. */
type HistoryView = ViewWithOptions & {
  readonly columnList?: string;
  readonly note?: string;
};

/** Rename/conversion instructions are intent, never physical schema facts. */
function comparisonSnapshot(snapshot: SchemaSnapshot, declared: SchemaSnapshot): SchemaSnapshot {
  const settled = settle(snapshot, declared);
  return {
    ...settled,
    views: settled.views.map((view) => {
      const { note: _note, viewOptions: _options, ...rest } = view as HistoryView;
      return rest;
    }),
    tables: settled.tables.map(
      ({ notes: _notes, features: _features, unmanaged: _kind, ...table }) => {
        const definition = declared.tables.find(
          (entry) =>
            entry.schema === table.schema &&
            (entry.name === table.name || entry.renamedFrom === table.name),
        );
        const explicitNames = new Set(
          definition?.constraints
            .map((constraint) => constraint.name)
            .filter((name) => name !== undefined),
        );
        return {
          ...table,
          constraints: table.constraints
            .map((constraint) => {
              const { name, ...unnamed } = constraint;
              return name && explicitNames.has(name) ? constraint : unnamed;
            })
            .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
        };
      },
    ),
  };
}

function physicalIdentity(snapshot: SchemaSnapshot, declared: SchemaSnapshot): string {
  const comparable = comparisonSnapshot(snapshot, declared);
  return canonicalJson({
    ...activeSnapshot(comparable),
    tables: activeSnapshot(comparable).tables.map(({ renamedFrom: _rename, ...table }) => ({
      ...table,
      columns: table.columns.map(
        ({ renamedFrom: _columnRename, convertUsing: _convert, ...column }) => column,
      ),
    })),
  });
}

const INSTRUCTIONS = new Set(["property", "name", "renamedFrom", "convertUsing"]);

function constraintDifferences(
  table: string,
  history: readonly object[],
  definition: readonly object[],
): string[] {
  const migrated = history.map(canonicalJson);
  const wanted = definition.map(canonicalJson);
  return [
    ...migrated
      .filter((value) => !wanted.includes(value))
      .map((entry) => `table ${table} has ${entry} only in the migrations`),
    ...wanted
      .filter((value) => !migrated.includes(value))
      .map((entry) => `table ${table} has ${entry} only in the definition`),
  ];
}

/** Names what a history and its definition disagree on. */
function differences(history: SchemaSnapshot, definition: SchemaSnapshot): string {
  const found: string[] = [];
  const pair = <V extends { readonly name: string }>(
    left: readonly V[],
    right: readonly V[],
    label: (name: string) => string,
    compare: (left: V, right: V) => void,
  ) => {
    for (const entry of left) {
      const other = right.find((candidate) => candidate.name === entry.name);
      if (other) compare(entry, other);
      else found.push(`${label(entry.name)} is in the migrations but not the definition`);
    }
    for (const entry of right) {
      if (!left.some((candidate) => candidate.name === entry.name))
        found.push(`${label(entry.name)} is in the definition but not the migrations`);
    }
  };
  const values = (subject: string, left: object, right: object) => {
    const a = left as Record<string, unknown>;
    const b = right as Record<string, unknown>;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (INSTRUCTIONS.has(key) || canonicalJson(a[key]) === canonicalJson(b[key])) continue;
      found.push(
        `${subject} ${key} is ${canonicalJson(a[key]) ?? "unset"} in the migrations and ${canonicalJson(b[key]) ?? "unset"} in the definition`,
      );
    }
  };
  pair(
    history.tables,
    definition.tables,
    (name) => `table ${name}`,
    (table, declared) => {
      const { columns, constraints, renamedFrom: _left, ...rest } = table;
      const {
        columns: declaredColumns,
        constraints: declaredConstraints,
        renamedFrom: _right,
        ...declaredRest
      } = declared;
      values(`table ${table.name}`, rest, declaredRest);
      pair(
        columns,
        declaredColumns,
        (name) => `column ${table.name}.${name}`,
        (column, other) => values(`column ${table.name}.${column.name}`, column, other),
      );
      found.push(...constraintDifferences(table.name, constraints, declaredConstraints));
    },
  );
  pair(
    history.views,
    definition.views,
    (name) => `view ${name}`,
    (view, other) => values(`view ${view.name}`, view, other),
  );
  return found.join("; ");
}

/** An error message, naming the differences where the comparison can explain them. */
function mismatch(
  database: LoadedDatabase,
  message: string,
  history: SchemaSnapshot,
  physical: SchemaSnapshot,
  declared: SchemaSnapshot,
): Error {
  if (database.definition.dialect !== "sqlite") {
    // Where the two differ on a table with undeclarable features, name them.
    const wanted = comparisonSnapshot(physical, declared).tables;
    const found = comparisonSnapshot(history, declared).tables.flatMap((table) => {
      const other = wanted.find(
        (entry) => entry.schema === table.schema && entry.name === table.name,
      );
      const features = history.tables.find(
        (entry) => entry.schema === table.schema && entry.name === table.name,
      );
      const { renamedFrom: _left, ...left } = table;
      const { renamedFrom: _right, ...right } = other ?? table;
      return features?.features && other && canonicalJson(left) !== canonicalJson(right)
        ? [`${tableLabel(table)} has ${describeFeatures(features)}`]
        : [];
    });
    if (found.length > 0)
      return new Error(
        `${message} ${found.join("; ")}. Differences: ${differences(comparisonSnapshot(history, declared), comparisonSnapshot(physical, declared))}. ${BY_HAND}`,
      );
  }
  const found = differences(
    comparisonSnapshot(history, declared),
    comparisonSnapshot(physical, declared),
  );
  return new Error(found ? `${message} Differences: ${found}.` : message);
}

type Warn = (warning: SchemaWarning) => void;

/** Warns about what the history has and the definition could not have said. */
function warnUndeclared(
  database: LoadedDatabase,
  history: SchemaSnapshot,
  physical: SchemaSnapshot,
  declared: SchemaSnapshot,
  warn: Warn,
): void {
  const key = (table: string, note: TableNote) => canonicalJson([table, note.column, note.feature]);
  const shared = new Set(
    physical.tables.flatMap((table) => (table.notes ?? []).map((note) => key(table.name, note))),
  );
  // Virtual tables are dropped from the comparison, so they are read from the history itself.
  const virtual = history.tables.filter((table) => table.virtual);
  for (const table of [...virtual, ...settle(history, declared).tables]) {
    for (const note of table.notes ?? []) {
      if (!shared.has(key(table.name, note)))
        warn({ database: database.name, table: table.name, ...note });
    }
  }
  for (const table of history.tables) {
    for (const { feature, meaning, column } of table.features ?? []) {
      warn({
        database: database.name,
        table: tableLabel(table),
        ...(column === undefined ? {} : { column }),
        feature,
        meaning,
      });
    }
  }
  for (const view of settle(history, declared).views as readonly HistoryView[]) {
    if (view.viewOptions !== undefined)
      warn({
        database: database.name,
        table: tableLabel(view),
        kind: "view",
        feature: "VIEW OPTIONS",
        meaning: `it has ${view.viewOptions}`,
      });
    if (view.note === undefined) continue;
    warn({
      database: database.name,
      table: view.name,
      kind: "view",
      feature: "COLUMN LIST",
      meaning: view.note,
    });
  }
}

async function validateOne(database: LoadedDatabase, warn: Warn): Promise<void> {
  const desired = activeSnapshot(snapshotDefinition(database.definition));
  const declared = comparable(database, desired);
  const replayed = await replay(database);
  try {
    const actual = activeSnapshot(replayed.current);
    const physical = await desiredPhysicalSnapshot(database, replayed, declared);
    warnUndeclared(database, actual, physical, declared, warn);
    if (physicalIdentity(actual, declared) !== physicalIdentity(physical, declared)) {
      throw mismatch(
        database,
        "Migration history does not produce the TypeScript schema definition.",
        actual,
        physical,
        declared,
      );
    }
    const descriptions = await describeRegisteredQueries(database.definition, replayed.scratch);
    const expected = generatedArtifacts(database, desired, descriptions, replayed.manifest);
    const target = path.join(database.databaseDir, GENERATED_FILE);
    const committed = await fs.readFile(target, "utf8").catch(() => null);
    if (committed !== expected) {
      throw new Error(`Generated artifact database/${GENERATED_FILE} is stale.`);
    }
  } finally {
    await replayed.scratch.close?.();
  }
}

function migrationContents(
  id: string,
  parent: string | null,
  sqlText: string,
  transactional: boolean,
  risk: NonNullable<BundledMigration["risk"]>,
): string {
  return `-- askr:id ${id}\n-- askr:parent ${parent ?? "none"}\n-- askr:transactional ${transactional}\n-- askr:risk ${risk}\n\n${sqlText.trim()}\n`;
}

async function generateOne(database: LoadedDatabase, warn: Warn): Promise<string | null> {
  const desired = snapshotDefinition(database.definition);
  const declared = comparable(database, desired);
  const replayed = await replay(database);
  let created: string | null = null;
  try {
    const physical = await desiredPhysicalSnapshot(database, replayed, declared);
    warnUndeclared(database, replayed.current, physical, declared, warn);
    if (database.definition.dialect === "postgres")
      guardFeatures(settle(replayed.current, declared), comparisonSnapshot(physical, declared));
    const delta = diffSnapshots(
      comparisonSnapshot(replayed.current, declared),
      comparisonSnapshot(physical, declared),
      database.definition.dialect,
      database.definition.dialect === "sqlite" ? declared : undefined,
    );
    if (delta) {
      const id = ulid();
      const parent = replayed.manifest.migrations.at(-1)?.id ?? null;
      const risk = /\b(?:DROP|ALTER\s+TABLE\b[^;]*\bTYPE\b)/i.test(sqlStructure(delta))
        ? "destructive"
        : "safe";
      const content = migrationContents(id, parent, delta, true, risk);
      const directory = path.join(database.databaseDir, "migrations");
      await fs.mkdir(directory, { recursive: true });
      created = path.join(directory, `${id}.sql`);
      await fs.writeFile(created, content, "utf8");
      try {
        await replayed.scratch.execute(content);
      } catch (error) {
        if (database.definition.dialect !== "sqlite") throw error;
        throw new Error(
          `SQLite cannot apply the generated change (${(error as Error).message}); write a manual migration that rebuilds the table.`,
          { cause: error },
        );
      }
    }
    const finalSnapshot = activeSnapshot((await replayed.scratch.introspect()) as SchemaSnapshot);
    if (physicalIdentity(finalSnapshot, declared) !== physicalIdentity(physical, declared)) {
      throw mismatch(
        database,
        "Generated migration did not produce the desired schema.",
        finalSnapshot,
        physical,
        declared,
      );
    }
    const manifest = await readMigrations(database.databaseDir);
    const descriptions = await describeRegisteredQueries(database.definition, replayed.scratch);
    await writeArtifacts(database, generatedArtifacts(database, desired, descriptions, manifest));
    return created;
  } catch (error) {
    if (created) await fs.unlink(created).catch(() => undefined);
    throw error;
  } finally {
    await replayed.scratch.close?.();
  }
}

async function refreshGenerated(database: LoadedDatabase, warn: Warn): Promise<void> {
  const desired = activeSnapshot(snapshotDefinition(database.definition));
  const declared = comparable(database, desired);
  const replayed = await replay(database);
  try {
    const physical = await desiredPhysicalSnapshot(database, replayed, declared);
    warnUndeclared(database, replayed.current, physical, declared, warn);
    if (physicalIdentity(replayed.current, declared) !== physicalIdentity(physical, declared)) {
      const error = mismatch(
        database,
        "Manual migration history does not produce the TypeScript schema definition.",
        replayed.current,
        physical,
        declared,
      );
      error.message += ` ${HAND_ORDER}`;
      throw error;
    }
    const descriptions = await describeRegisteredQueries(database.definition, replayed.scratch);
    await writeArtifacts(
      database,
      generatedArtifacts(database, desired, descriptions, replayed.manifest),
    );
  } finally {
    await replayed.scratch.close?.();
  }
}

async function createManualMigration(
  database: LoadedDatabase,
  transactional: boolean,
): Promise<string> {
  const manifest = await readMigrations(database.databaseDir);
  const id = ulid();
  const content = migrationContents(
    id,
    manifest.migrations.at(-1)?.id ?? null,
    "-- Write the forward-only data or DDL transition here.",
    transactional,
    "review",
  );
  const directory = path.join(database.databaseDir, "migrations");
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, `${id}.sql`);
  await fs.writeFile(file, content, "utf8");
  return file;
}

interface ParsedArgs {
  readonly command: readonly string[];
  readonly database?: string;
  readonly all: boolean;
  readonly yes: boolean;
  readonly json: boolean;
  readonly cwd: string;
  readonly nonTransactional: boolean;
  readonly lockTimeoutMs?: number;
  readonly resolution: "applied" | "rolled-back";
}

function parseArgs(args: readonly string[], defaultCwd: string): ParsedArgs {
  const command: string[] = [];
  let database: string | undefined;
  let all = false;
  let yes = false;
  let json = false;
  let cwd = defaultCwd;
  let nonTransactional = false;
  let help = false;
  let lockTimeoutMs: number | undefined;
  let resolution: "applied" | "rolled-back" = "applied";
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index]!;
    if (value === "--database") {
      database = args[++index];
      if (!database) throw new Error("--database requires a value.");
    } else if (value.startsWith("--database=")) database = value.slice(11);
    else if (value === "--all") all = true;
    else if (value === "--yes") yes = true;
    else if (value === "--json") json = true;
    else if (value === "--non-transactional") nonTransactional = true;
    else if (value === "--applied") resolution = "applied";
    else if (value === "--rolled-back") resolution = "rolled-back";
    else if (value === "--help" || value === "-h") help = true;
    else if (value === "--lock-timeout-ms" || value.startsWith("--lock-timeout-ms=")) {
      const next = value.includes("=") ? value.slice(value.indexOf("=") + 1) : args[++index];
      if (!next || !/^\d+$/.test(next) || !Number.isFinite(Number(next)))
        throw new Error("--lock-timeout-ms requires a number of milliseconds.");
      lockTimeoutMs = Number(next);
    } else if (value === "--cwd") {
      const next = args[++index];
      if (!next) throw new Error("--cwd requires a value.");
      cwd = path.resolve(next);
    } else if (value.startsWith("--cwd=")) cwd = path.resolve(value.slice(6));
    else if (value.startsWith("-")) throw new Error(`Unknown option ${value}.`);
    else command.push(value);
  }
  return {
    command: help ? ["help"] : command,
    ...(database === undefined ? {} : { database }),
    all,
    yes,
    json,
    cwd,
    nonTransactional,
    ...(lockTimeoutMs === undefined ? {} : { lockTimeoutMs }),
    resolution,
  };
}

function helpText(): string {
  return `askr database - Generate, validate, and migrate Askr databases

Usage:
  askr database validate [--database <name>]
  askr database generate [--database <name>]
  askr database migration create [--database <name>] [--non-transactional]
  askr database migration status --database <name>
  askr database migration plan --database <name>
  askr database migration apply --database <name> [--yes]
  askr database migration resolve <id> --database <name> [--applied|--rolled-back]

Options:
  --all                 Select all configured databases explicitly
  --lock-timeout-ms <n> Give up after waiting this long for another migration runner
  --cwd <dir>           Resolve database/index.ts from another directory
  --json                Emit machine-readable output
  --yes                 Apply the displayed migration plan without prompting
`;
}

async function defaultConfirm(message: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await reader.question(`${message} [y/N] `);
    return /^y(?:es)?$/i.test(answer.trim());
  } finally {
    reader.close();
  }
}

/**
 * Waiting for another runner: says so, and lets Ctrl+C end the wait. The handler is in place
 * only while waiting, so it does not change what Ctrl+C does to a running migration.
 */
function lockWait(database: LoadedDatabase, io: DatabaseCliIo, lockTimeoutMs?: number) {
  const controller = new AbortController();
  const interrupt = () =>
    controller.abort(new Error("Stopped waiting for the migration lock. Nothing was applied."));
  let listening = false;
  const done = () => {
    process.removeListener("SIGINT", interrupt);
    listening = false;
  };
  return {
    options: {
      signal: controller.signal,
      ...(lockTimeoutMs === undefined ? {} : { lockTimeoutMs }),
    },
    waiting(wait: { readonly durationMs?: number; readonly holder?: MigrationLockHolder }) {
      if (!listening) process.once("SIGINT", interrupt);
      listening = true;
      io.error(
        `${database.name}: waiting for the migration lock (${Math.round((wait.durationMs ?? 0) / 1000)} s so far)${describeHolder(wait.holder)}. Press Ctrl+C to stop.`,
      );
    },
    done,
  };
}

async function targetAdapter(database: LoadedDatabase): Promise<DatabaseAdapter> {
  const adapter = await database.definition.target();
  const shadow = configuredIdentity(() => database.definition.scratchIdentity);
  if (shadow !== undefined && adapter.identity === shadow) {
    await adapter.close?.();
    throw new Error(
      "Target and scratch database identities are equal; refusing migration command.",
    );
  }
  return adapter;
}

/**
 * Runs the `askr-orm` database CLI (validate, generate, migration create/status/plan/apply/resolve)
 * against the databases discovered under `options.cwd`, writing results via `options.io`.
 *
 * @param args CLI arguments, e.g. `["migration", "apply", "--yes"]`.
 * @returns The process exit code: `0` on success, `1` on error.
 */
export async function runDatabaseCli(
  args: readonly string[],
  options: RunDatabaseCliOptions = {},
): Promise<number> {
  const io = options.io ?? console;
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(args, options.cwd ?? process.cwd());
    if (
      parsed.command.length === 0 ||
      parsed.command[0] === "help" ||
      parsed.command[0] === "--help"
    ) {
      io.log(helpText().trimEnd());
      return 0;
    }
    const loaded = await loadDatabases(parsed.cwd);
    const action = parsed.command.join(" ");
    const migrationCommand = parsed.command[0] === "migration";
    const selected = selectDatabases(loaded, parsed.database, parsed.all, migrationCommand);
    const results: unknown[] = [];
    const warnings: SchemaWarning[] = [];
    const warned = new Set<string>();
    const warn: Warn = (warning) => {
      // Two clauses of one table can earn the same words.
      const text = canonicalJson(warning)!;
      if (warned.has(text)) return;
      warned.add(text);
      warnings.push(warning);
      options.onWarning?.(warning);
      if (parsed.json) return;
      const column = warning.column === undefined ? "" : ` on column ${warning.column}`;
      const sqlite =
        selected.find((entry) => entry.name === warning.database)?.definition.dialect === "sqlite";
      const change =
        warning.kind === "view"
          ? "recreating the view"
          : sqlite
            ? "a table rebuild"
            : "a manual migration that changes it";
      io.error(
        `${warning.database}: warning: ${warning.kind ?? "table"} ${warning.table} has ${warning.feature}${column}: ${warning.meaning}. A definition cannot declare it, so ${change} has to repeat it.`,
      );
    };
    for (const database of selected) {
      if (action === "validate") {
        await validateOne(database, warn);
        results.push({ database: database.name, status: "valid" });
      } else if (action === "generate") {
        const file = await generateOne(database, warn);
        results.push({
          database: database.name,
          status: file ? "generated" : "unchanged",
          migration: file ? path.relative(database.projectRoot, file) : null,
        });
      } else if (action === "migration create") {
        const file = await createManualMigration(database, !parsed.nonTransactional);
        try {
          await refreshGenerated(database, warn);
        } catch (error) {
          await fs.unlink(file).catch(() => undefined);
          throw error;
        }
        results.push({
          database: database.name,
          status: "created",
          migration: path.relative(database.projectRoot, file),
        });
      } else if (
        action === "migration status" ||
        action === "migration plan" ||
        action === "migration apply"
      ) {
        const adapter = await targetAdapter(database);
        try {
          const manifest = await readMigrations(database.databaseDir);
          const { createMigrationsApi } = await import("./migrations");
          const client = createMigrationsApi(adapter, manifest);
          // Before applying, wait for a running apply: its unfinished entry is not a failure.
          const wait = lockWait(database, io, parsed.lockTimeoutMs);
          let plan: MigrationPlan;
          try {
            // As in apply(), a SQLite database with nothing to do is not locked.
            const settled =
              action === "migration apply" && adapter.dialect === "sqlite"
                ? await client.plan().catch(() => undefined)
                : undefined;
            plan =
              action === "migration apply" && adapter.migrationLock && settled?.pending.length !== 0
                ? await adapter.migrationLock(
                    (session) => {
                      wait.done();
                      return createMigrationsApi(session, manifest).plan();
                    },
                    { ...wait.options, onWait: (waiting) => wait.waiting(waiting) },
                  )
                : await client.plan();
          } finally {
            wait.done();
          }
          if (action === "migration apply") {
            if (!parsed.json) {
              io.log(
                `${database.name}: ${plan.pending.length} pending migration(s)\n${plan.pending
                  .map(
                    (entry) =>
                      `  ${entry.id} [${entry.risk ?? "review"}] ${entry.transactional ? "transactional" : "NON-TRANSACTIONAL"}`,
                  )
                  .join("\n")}`,
              );
            }
            if (
              plan.pending.length > 0 &&
              !parsed.yes &&
              !(await (options.confirm ?? defaultConfirm)("Apply this exact migration plan?"))
            ) {
              throw new Error("Migration apply cancelled.");
            }
            const applied = await client
              .apply({
                ...wait.options,
                onEvent: (event) => {
                  if (event.type === "lock-waiting") wait.waiting(event);
                  else wait.done();
                },
              })
              .finally(() => wait.done());
            results.push({ database: database.name, status: "applied", ...applied });
          } else {
            results.push({ database: database.name, status: "planned", plan });
          }
        } finally {
          await adapter.close?.();
        }
      } else if (parsed.command[0] === "migration" && parsed.command[1] === "resolve") {
        const id = parsed.command[2];
        if (!id) throw new Error("migration resolve requires an id.");
        const resolution = parsed.resolution;
        const adapter = await targetAdapter(database);
        try {
          const manifest = await readMigrations(database.databaseDir);
          const client = (await import("./migrations")).createMigrationsApi(adapter, manifest);
          await client.resolve(id, resolution);
          results.push({ database: database.name, status: "resolved", id, resolution });
        } finally {
          await adapter.close?.();
        }
      } else {
        throw new Error(`Unknown database command: ${action}`);
      }
    }
    if (parsed.json) {
      const reported = results.map((result) => {
        const name = (result as { database: string }).database;
        const own = warnings
          .filter((warning) => warning.database === name)
          .map(({ database: _database, ...warning }) => warning);
        return own.length === 0 ? result : { ...(result as object), warnings: own };
      });
      io.log(JSON.stringify({ status: "ok", results: reported }));
    } else {
      for (const result of results) {
        const value = result as Record<string, unknown>;
        if (value.plan) {
          const plan = value.plan as {
            pending: readonly BundledMigration[];
            applied: readonly unknown[];
          };
          io.log(
            `${value.database}: ${plan.applied.length} applied, ${plan.pending.length} pending`,
          );
        } else {
          io.log(
            `${value.database}: ${value.status}${value.migration ? ` (${value.migration})` : ""}`,
          );
        }
      }
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.error(
      args.includes("--json") ? JSON.stringify({ status: "error", error: message }) : message,
    );
    return 1;
  }
}

/** Checks whether a discoverable database entry file exists under `cwd`. */
export async function hasDatabaseEntry(cwd: string): Promise<boolean> {
  return findDatabaseEntry(cwd).then(
    () => true,
    () => false,
  );
}

/** Runs `askr-orm validate` against the database(s) discovered under `cwd`, capturing its output. */
export async function validateDiscoveredDatabase(cwd: string): Promise<{
  readonly status: "passed" | "failed";
  readonly stdout: string;
  readonly stderr: string;
}> {
  const logs: string[] = [];
  const errors: string[] = [];
  const code = await runDatabaseCli(["validate", "--cwd", cwd], {
    cwd,
    io: {
      log: (value = "") => logs.push(String(value)),
      error: (value = "") => errors.push(String(value)),
    },
  });
  return {
    status: code === 0 ? "passed" : "failed",
    stdout: logs.join("\n"),
    stderr: errors.join("\n"),
  };
}
