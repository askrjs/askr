import type {
  DatabaseAdapter,
  DatabaseOpenOptions,
  ExecutionResult,
  QueryOptions,
  TelemetryOptions,
  TransactionOptions,
} from "./adapter";
import {
  LARGE_INTEGER_FIELDS,
  decodeValue,
  encodeValue,
  holdsLargeIntegers,
  type DecodedQueryOptions,
} from "./column-values";
import { normalizeDatabaseError } from "./errors";
import type { AnyTable, ColumnValue, InferInsert, InferKey, InferPatch, InferRow } from "./schema";
import { quoteIdentifier } from "./naming";
import { tableQuery, type References, type SelectQuery } from "./query";
import type { SqlQuery } from "./sql";
import { createMigrationsApi, type MigrationManifest, type MigrationsApi } from "./migrations";
import type { RegisteredQuery } from "./registered-query";

/** Outcome of a write operation that did not request rows back. */
export interface WriteResult {
  readonly rowsAffected: number;
}

/** Option marker requesting that a write operation return the single affected row. */
export interface ReturningRow {
  readonly returning: "row";
}

/** Option marker requesting that a write operation return all affected rows. */
export interface ReturningRows {
  readonly returning: "rows";
}

/** Option marker requesting only a {@link WriteResult} status, without returned rows (the default). */
export interface ReturningStatus {
  readonly returning?: "status";
}

/** The most bind parameters one statement may have. */
const PARAMETER_LIMITS = {
  postgres: { database: "PostgreSQL", parameters: 65_535 },
  sqlite: { database: "SQLite", parameters: 32_766 },
} as const;

/** The values an input provides: `undefined` means omitted, while `null` writes NULL. */
function providedEntries(table: AnyTable, input: object): [string, unknown][] {
  return Object.entries(input).filter(([property, value]) => {
    if (!Object.hasOwn(table.$columns, property))
      throw new Error(`Unknown ${table.$name} property ${property}.`);
    return value !== undefined;
  });
}

interface ColumnRun {
  readonly rows: Record<string, unknown>[];
  readonly columns: readonly string[];
}

/** Splits rows into runs of neighbors that provide the same columns. */
function columnRuns(rows: readonly Record<string, unknown>[], properties: string[]): ColumnRun[] {
  const runs: ColumnRun[] = [];
  for (const row of rows) {
    const columns = properties.filter((key) => Object.hasOwn(row, key));
    const last = runs.at(-1);
    if (
      last &&
      columns.length === last.columns.length &&
      columns.every((key, index) => key === last.columns[index])
    ) {
      last.rows.push(row);
    } else {
      runs.push({ rows: [row], columns });
    }
  }
  return runs;
}

function effectiveBatchChunkSize(
  configuredChunkSize: number,
  propertyCount: number,
  operation: "insertMany" | "upsertMany",
  sqlite: boolean,
): number {
  if (propertyCount === 0) throw new Error(`${operation} rows require at least one value.`);
  const { database, parameters } = PARAMETER_LIMITS[sqlite ? "sqlite" : "postgres"];
  const parameterBound = Math.floor(parameters / propertyCount);
  if (parameterBound < 1) {
    throw new Error(
      `${operation} rows contain ${propertyCount} values, exceeding ${database}'s ${parameters}-parameter statement limit.`,
    );
  }
  return Math.min(configuredChunkSize, parameterBound);
}

type PrimaryKeyName<T extends AnyTable> = {
  [K in keyof T["$columns"]]: K extends keyof InferKey<T> ? K : never;
}[keyof T["$columns"]];
type PrimaryKeyInput<T extends AnyTable> =
  | ColumnValue<T["$columns"][PrimaryKeyName<T>]>
  | Readonly<Pick<InferRow<T>, PrimaryKeyName<T>>>;

function qualifiedTable(table: AnyTable): string {
  return `${quoteIdentifier(table.$schema)}.${quoteIdentifier(table.$name)}`;
}

function decodeRow<T extends AnyTable>(
  table: T,
  row: Record<string, unknown>,
  sqlite: boolean,
): InferRow<T> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(table.$columns).map(([property, column]) => [
        property,
        decodeValue(column, row[column.ast.name], sqlite),
      ]),
    ),
  ) as InferRow<T>;
}

/** Marks a statement whose returned rows are decoded as the table's. */
function decoded(table: AnyTable, options: QueryOptions): DecodedQueryOptions {
  const big = Object.values(table.$columns).filter(holdsLargeIntegers);
  return { ...options, [LARGE_INTEGER_FIELDS]: new Set(big.map((column) => column.ast.name)) };
}

function keyEntries<T extends AnyTable>(
  table: T,
  key: PrimaryKeyInput<T>,
): readonly [string, unknown][] {
  const primary = Object.entries(table.$columns).filter(([, column]) => column.ast.primaryKey);
  if (primary.length === 0) throw new Error(`${table.$name} has no primary key.`);
  if (primary.length === 1 && (key === null || typeof key !== "object" || key instanceof Date)) {
    return [[primary[0]?.[0] as string, key]];
  }
  if (!key || typeof key !== "object") {
    throw new Error(`${table.$name} has a composite primary key; pass a key object.`);
  }
  return primary.map(([property]) => {
    if (!(property in key)) throw new Error(`Missing primary key property ${property}.`);
    return [property, (key as Record<string, unknown>)[property]];
  });
}

function whereKey<T extends AnyTable>(
  table: T,
  key: PrimaryKeyInput<T>,
  start: number,
  sqlite: boolean,
): { readonly text: string; readonly values: readonly unknown[] } {
  const entries = keyEntries(table, key);
  return {
    text: entries
      .map(([property], index) => {
        const column = table.$columns[property];
        return `${quoteIdentifier(column?.ast.name ?? property)} = $${start + index}`;
      })
      .join(" AND "),
    values: entries.map(([property, value]) =>
      encodeValue(table.$columns[property]!, value, sqlite),
    ),
  };
}

async function execute(
  adapter: DatabaseAdapter,
  query: SqlQuery,
  options: QueryOptions,
  telemetry: TelemetryOptions | undefined,
  operation: string,
): Promise<ExecutionResult<Record<string, unknown>>> {
  const started = performance.now();
  let result: ExecutionResult<Record<string, unknown>>;
  try {
    result = await adapter.execute(query, options);
  } catch (error) {
    const normalized = normalizeDatabaseError(error);
    try {
      telemetry?.onEvent({
        operation,
        durationMs: performance.now() - started,
        error: normalized,
        ...(telemetry.includeSql ? { sql: query.text } : {}),
      });
    } catch {
      // Telemetry is observational and must never replace a database failure.
    }
    throw normalized;
  }
  try {
    telemetry?.onEvent({
      operation,
      durationMs: performance.now() - started,
      rowCount: result.rowCount,
      ...(telemetry.includeSql ? { sql: query.text } : {}),
    });
  } catch {
    // A telemetry sink cannot turn a committed operation into an application failure.
  }
  return result;
}

/**
 * Typed CRUD and query surface for a single table, backed by a {@link DatabaseAdapter}.
 * Instances are created internally by {@link createDatabaseClient}; the select-query
 * methods delegate to a fresh {@link SelectQuery} for that table.
 */
export class TableClient<T extends AnyTable> {
  readonly definition: T;

  constructor(
    definition: T,
    private readonly adapter: DatabaseAdapter,
    private readonly telemetry?: TelemetryOptions,
    private readonly inTransaction = false,
  ) {
    this.definition = definition;
  }

  private get sqlite(): boolean {
    return this.adapter.dialect === "sqlite";
  }

  private query(): SelectQuery<InferRow<T>, References<T, T["$name"]>> {
    return tableQuery(this.adapter, this.definition);
  }

  select: SelectQuery<InferRow<T>, References<T, T["$name"]>>["select"] = (projection) =>
    this.query().select(projection);
  where: SelectQuery<InferRow<T>, References<T, T["$name"]>>["where"] = (predicate) =>
    this.query().where(predicate);
  join: SelectQuery<InferRow<T>, References<T, T["$name"]>>["join"] = (target, options) =>
    this.query().join(target, options);
  leftJoin: SelectQuery<InferRow<T>, References<T, T["$name"]>>["leftJoin"] = (target, options) =>
    this.query().leftJoin(target, options);
  rightJoin: SelectQuery<InferRow<T>, References<T, T["$name"]>>["rightJoin"] = (target, options) =>
    this.query().rightJoin(target, options);
  fullJoin: SelectQuery<InferRow<T>, References<T, T["$name"]>>["fullJoin"] = (target, options) =>
    this.query().fullJoin(target, options);
  orderBy: SelectQuery<InferRow<T>, References<T, T["$name"]>>["orderBy"] = (
    expression,
    direction,
  ) => this.query().orderBy(expression, direction);
  groupBy: SelectQuery<InferRow<T>, References<T, T["$name"]>>["groupBy"] = (...groups) =>
    this.query().groupBy(...groups);
  having: SelectQuery<InferRow<T>, References<T, T["$name"]>>["having"] = (predicate) =>
    this.query().having(predicate);
  limit: SelectQuery<InferRow<T>, References<T, T["$name"]>>["limit"] = (value) =>
    this.query().limit(value);
  offset: SelectQuery<InferRow<T>, References<T, T["$name"]>>["offset"] = (value) =>
    this.query().offset(value);
  distinct: SelectQuery<InferRow<T>, References<T, T["$name"]>>["distinct"] = () =>
    this.query().distinct();
  with: SelectQuery<InferRow<T>, References<T, T["$name"]>>["with"] = (name, query) =>
    this.query().with(name, query);
  prepare: SelectQuery<InferRow<T>, References<T, T["$name"]>>["prepare"] = (name) =>
    this.query().prepare(name);
  stream: SelectQuery<InferRow<T>, References<T, T["$name"]>>["stream"] = (options) =>
    this.query().stream(options);

  /** Compiles the default `SELECT * FROM <table>` query to SQL without executing it. */
  toSQL(): SqlQuery {
    return this.query().toSQL();
  }

  /** Fetches every row in the table. */
  all(options?: QueryOptions): Promise<readonly InferRow<T>[]> {
    return this.query().execute(options);
  }

  /** Fetches a single row by primary key, or `null` if no row matches. */
  async get(key: PrimaryKeyInput<T>, options: QueryOptions = {}): Promise<InferRow<T> | null> {
    const where = whereKey(this.definition, key, 1, this.sqlite);
    const query = {
      text: `SELECT * FROM ${qualifiedTable(this.definition)} WHERE ${where.text} LIMIT 1`,
      values: where.values,
    };
    const result = await execute(
      this.adapter,
      query,
      decoded(this.definition, options),
      this.telemetry,
      `${this.definition.$name}.get`,
    );
    const row = result.rows[0];
    return row ? decodeRow(this.definition, row, this.sqlite) : null;
  }

  /** Inserts a single row. Pass `{ returning: "row" }` to get the inserted row back. */
  async insert(
    input: InferInsert<T>,
    options?: ReturningStatus & QueryOptions,
  ): Promise<WriteResult>;
  async insert(input: InferInsert<T>, options: ReturningRow & QueryOptions): Promise<InferRow<T>>;
  async insert(
    input: InferInsert<T>,
    options: (ReturningStatus | ReturningRow) & QueryOptions = {},
  ): Promise<WriteResult | InferRow<T>> {
    if (
      options.returning !== undefined &&
      options.returning !== "status" &&
      options.returning !== "row"
    ) {
      throw new Error('insert returning must be "status" or "row".');
    }
    const entries = providedEntries(this.definition, input);
    if (entries.length === 0) throw new Error("insert requires at least one value.");
    const columns = entries.map(([property]) =>
      quoteIdentifier(this.definition.$columns[property]!.ast.name),
    );
    const values = entries.map(([property, value]) =>
      encodeValue(this.definition.$columns[property]!, value, this.sqlite),
    );
    const returning = options.returning === "row";
    const query = {
      text: `INSERT INTO ${qualifiedTable(this.definition)} (${columns.join(", ")}) VALUES (${values
        .map((_, index) => `$${index + 1}`)
        .join(", ")})${returning ? " RETURNING *" : ""}`,
      values,
    };
    const result = await execute(
      this.adapter,
      query,
      decoded(this.definition, options),
      this.telemetry,
      `${this.definition.$name}.insert`,
    );
    if (!returning) return { rowsAffected: result.rowCount };
    const row = result.rows[0];
    if (!row) throw new Error("INSERT RETURNING did not return a row.");
    return decodeRow(this.definition, row, this.sqlite);
  }

  /**
   * Inserts many rows in chunks (default 1000 per statement, via `options.chunkSize`), capped by
   * row width so no statement exceeds the database's bind-parameter limit. Pass
   * `{ returning: "rows" }` to get all inserted rows back.
   */
  async insertMany(
    inputs: readonly InferInsert<T>[],
    options: (ReturningStatus | ReturningRows) &
      QueryOptions & { readonly chunkSize?: number } = {},
  ): Promise<WriteResult | readonly InferRow<T>[]> {
    return this.writeMany(inputs, options, "insertMany");
  }

  /** Updates the row matching the primary key with the given patch. */
  async update(
    key: PrimaryKeyInput<T>,
    patch: InferPatch<T>,
    options?: ReturningStatus & QueryOptions,
  ): Promise<WriteResult>;
  async update(
    key: PrimaryKeyInput<T>,
    patch: InferPatch<T>,
    options: ReturningRow & QueryOptions,
  ): Promise<InferRow<T> | null>;
  async update(
    key: PrimaryKeyInput<T>,
    patch: InferPatch<T>,
    options: (ReturningStatus | ReturningRow) & QueryOptions = {},
  ): Promise<WriteResult | InferRow<T> | null> {
    if (
      options.returning !== undefined &&
      options.returning !== "status" &&
      options.returning !== "row"
    ) {
      throw new Error('update returning must be "status" or "row".');
    }
    const entries = providedEntries(this.definition, patch);
    if (entries.length === 0) throw new Error("update requires a non-empty patch.");
    const values = entries.map(([property, value]) =>
      encodeValue(this.definition.$columns[property]!, value, this.sqlite),
    );
    const assignments = entries.map(([property], index) => {
      const column = this.definition.$columns[property]!;
      return `${quoteIdentifier(column.ast.name)} = $${index + 1}`;
    });
    const where = whereKey(this.definition, key, values.length + 1, this.sqlite);
    values.push(...where.values);
    const returning = options.returning === "row";
    const query = {
      text: `UPDATE ${qualifiedTable(this.definition)} SET ${assignments.join(", ")} WHERE ${where.text}${returning ? " RETURNING *" : ""}`,
      values,
    };
    const result = await execute(
      this.adapter,
      query,
      decoded(this.definition, options),
      this.telemetry,
      `${this.definition.$name}.update`,
    );
    if (!returning) return { rowsAffected: result.rowCount };
    const row = result.rows[0];
    return row ? decodeRow(this.definition, row, this.sqlite) : null;
  }

  /** Deletes the row matching the primary key. */
  async delete(key: PrimaryKeyInput<T>, options: QueryOptions = {}): Promise<WriteResult> {
    const where = whereKey(this.definition, key, 1, this.sqlite);
    const result = await execute(
      this.adapter,
      {
        text: `DELETE FROM ${qualifiedTable(this.definition)} WHERE ${where.text}`,
        values: where.values,
      },
      options,
      this.telemetry,
      `${this.definition.$name}.delete`,
    );
    return { rowsAffected: result.rowCount };
  }

  /**
   * Inserts many rows, updating non-primary-key columns on conflict (`ON CONFLICT ... DO UPDATE`),
   * in chunks (default 1000 per statement, via `options.chunkSize`) capped by row width so no
   * statement exceeds the database's bind-parameter limit. Requires the table to have a
   * primary key.
   *
   * An existing row keeps the columns its input leaves out. Neighboring rows that provide the
   * same columns share a statement; a chunk that needs several runs them in one transaction and
   * ignores `options.preparedName`.
   */
  async upsertMany(
    inputs: readonly InferInsert<T>[],
    options: QueryOptions & {
      readonly chunkSize?: number;
      readonly returning?: "status" | "rows";
    } = {},
  ): Promise<WriteResult | readonly InferRow<T>[]> {
    return this.writeMany(inputs, options, "upsertMany");
  }

  private async writeMany(
    inputs: readonly InferInsert<T>[],
    options: QueryOptions & { readonly chunkSize?: number; readonly returning?: "status" | "rows" },
    operation: "insertMany" | "upsertMany",
  ): Promise<WriteResult | readonly InferRow<T>[]> {
    if (
      options.returning !== undefined &&
      options.returning !== "status" &&
      options.returning !== "rows"
    ) {
      throw new Error(`${operation} returning must be "status" or "rows".`);
    }
    if (inputs.length === 0) return options.returning === "rows" ? [] : { rowsAffected: 0 };
    const returning = options.returning === "rows";
    const records = inputs.map((input) =>
      Object.fromEntries(providedEntries(this.definition, input)),
    );
    const allProperties = [...new Set(records.flatMap((record) => Object.keys(record)))];
    const columnsByProperty = this.definition.$columns;
    const keys = Object.entries(columnsByProperty)
      .filter(([, column]) => column.ast.primaryKey)
      .map(([property, column]) => ({ property, name: quoteIdentifier(column.ast.name) }));
    if (operation === "upsertMany" && !keys.length)
      throw new Error("upsertMany requires a primary key.");
    const chunkSize = options.chunkSize ?? 1000;
    if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) throw new Error("Invalid chunkSize.");
    const effectiveChunkSize = effectiveBatchChunkSize(
      chunkSize,
      allProperties.length,
      operation,
      this.sqlite,
    );
    let rowsAffected = 0;
    const rows: InferRow<T>[] = [];
    const sqlite = this.sqlite;
    const { preparedName: _name, ...unnamed } = options;
    // SQLite has no DEFAULT tuple or UPSERT after DEFAULT VALUES, so a run of entirely omitted
    // rows writes the database's declared default for its column.
    let defaultTuple: string | undefined;
    const readDefaultTuple = async () => {
      const result = await this.adapter.execute<{ dflt_value: string | null }>(
        {
          text: "SELECT dflt_value FROM pragma_table_info($1) WHERE name = $2",
          values: [this.definition.$name, columnsByProperty[allProperties[0]!]!.ast.name],
        },
        unnamed,
      );
      return `(${result.rows[0]?.dflt_value ?? "NULL"})`;
    };
    const write = async (
      connection: DatabaseAdapter,
      { rows: group, columns: properties }: ColumnRun,
      statementOptions: QueryOptions,
    ): Promise<void> => {
      // A run of entirely omitted rows still has to name one column.
      const written = properties.length ? properties : [allProperties[0]!];
      const values: unknown[] = [];
      const columns = written.map((property) =>
        quoteIdentifier(columnsByProperty[property]!.ast.name),
      );
      const tuples = group.map((record) => {
        if (sqlite && properties.length === 0) return defaultTuple!;
        return `(${written
          .map((property) => {
            if (!Object.hasOwn(record, property)) return "DEFAULT";
            values.push(encodeValue(columnsByProperty[property]!, record[property], sqlite));
            return `$${values.length}`;
          })
          .join(", ")})`;
      });
      let conflict = "";
      let keyOnly = false;
      if (operation === "upsertMany") {
        const updates = properties
          .filter((property) => !columnsByProperty[property]!.ast.primaryKey)
          .map((property) => {
            const name = quoteIdentifier(columnsByProperty[property]!.ast.name);
            return `${name} = EXCLUDED.${name}`;
          });
        keyOnly = !updates.length && properties.length === keys.length;
        // DO NOTHING returns no row. A row that conflicts on a defaulted key cannot
        // be read back by that key, so assign the key to itself to return it.
        if (returning && !updates.length && !keyOnly) {
          const key = keys[0]!.name;
          updates.push(`${key} = ${quoteIdentifier(this.definition.$name)}.${key}`);
        }
        conflict = ` ON CONFLICT (${keys.map(({ name }) => name).join(", ")}) DO ${updates.length ? "UPDATE SET " + updates.join(", ") : "NOTHING"}`;
      }
      const result = await execute(
        connection,
        {
          text: `INSERT INTO ${qualifiedTable(this.definition)} (${columns.join(", ")}) VALUES ${tuples.join(", ")}${conflict}${returning ? " RETURNING *" : ""}`,
          values,
        },
        decoded(this.definition, statementOptions),
        this.telemetry,
        `${this.definition.$name}.${operation}`,
      );
      rowsAffected += result.rowCount;
      if (!returning) return;
      if (!keyOnly || result.rows.length === group.length) {
        rows.push(...result.rows.map((row) => decodeRow(this.definition, row, sqlite)));
        return;
      }
      // Some rows were already stored. Read them instead of issuing an update that
      // would run triggers and need more privileges.
      const table = new TableClient(this.definition, connection, this.telemetry);
      const { preparedName: _name, ...readOptions } = statementOptions;
      for (const record of group) {
        const row = await table.get(record as PrimaryKeyInput<T>, readOptions);
        if (row) rows.push(row);
      }
    };
    // PostgreSQL can insert mixed rows in one statement by writing DEFAULT for a missing value.
    const split = operation === "upsertMany" || sqlite;
    for (let index = 0; index < records.length; index += effectiveChunkSize) {
      const chunk = records.slice(index, index + effectiveChunkSize);
      const runs = split
        ? columnRuns(chunk, allProperties)
        : [{ rows: chunk, columns: allProperties }];
      // Read before the transaction: a read inside it would keep SQLite from waiting for
      // another writer when the transaction then writes.
      if (sqlite && runs.some((run) => run.columns.length === 0))
        defaultTuple ??= await readDefaultTuple();
      // A prepared name identifies one statement text.
      const single = runs.length === 1 && chunk.length === records.length;
      const writeRuns = async (connection: DatabaseAdapter) => {
        for (const run of runs) await write(connection, run, single ? options : unnamed);
      };
      // A failed statement already aborts a surrounding PostgreSQL transaction, and
      // savepoints of concurrent calls on its one connection would overlap.
      if (runs.length > 1 && (sqlite || !this.inTransaction))
        await this.adapter.transaction(writeRuns);
      else await writeRuns(this.adapter);
    }
    return returning ? rows : { rowsAffected };
  }

  /** Inserts a single row, updating non-primary-key columns on conflict. See {@link upsertMany}. */
  async upsert(
    input: InferInsert<T>,
    options: QueryOptions & { readonly returning?: "status" | "row" } = {},
  ): Promise<WriteResult | InferRow<T>> {
    if (
      options.returning !== undefined &&
      options.returning !== "status" &&
      options.returning !== "row"
    ) {
      throw new Error('upsert returning must be "status" or "row".');
    }
    const result = await this.upsertMany([input], {
      ...options,
      returning: options.returning === "row" ? "rows" : "status",
    });
    if (options.returning !== "row") return result as WriteResult;
    const row = (result as readonly InferRow<T>[])[0];
    if (!row) throw new Error("UPSERT RETURNING did not return a row.");
    return row;
  }
}

/** Maps each table in a schema record to its corresponding {@link TableClient}. */
export type DatabaseTables<T extends Record<string, AnyTable>> = {
  readonly [K in keyof T]: TableClient<T[K]>;
};

type QueryFunctions<Q extends Record<string, RegisteredQuery<Record<string, unknown>>>> = {
  readonly [K in keyof Q]: Q[K] extends RegisteredQuery<infer P, infer Row>
    ? (params: P, options?: QueryOptions) => Promise<readonly Row[]>
    : never;
};

/**
 * Full client returned by {@link createDatabaseClient}: a {@link TableClient} per table, callable
 * registered queries, a migrations API, transaction support, and connection close.
 */
export type DatabaseClient<
  T extends Record<string, AnyTable>,
  Q extends Record<string, RegisteredQuery<Record<string, unknown>>> = Record<never, never>,
> = DatabaseTables<T> & {
  readonly queries: QueryFunctions<Q>;
  readonly migrations: MigrationsApi;
  transaction<R>(
    callback: (database: DatabaseClient<T, Q>) => Promise<R>,
    options?: TransactionOptions,
  ): Promise<R>;
  close(): Promise<void>;
};

/**
 * Builds a {@link DatabaseClient} exposing one {@link TableClient} per table, the given
 * registered queries as callable functions, a migrations API, and transaction support.
 *
 * @param tables Table definitions, keyed by the name used on the resulting client.
 * @param adapter Low-level connection to run queries against.
 * @param manifest Bundled migrations exposed through `client.migrations`.
 * @param options Open options (e.g. telemetry).
 * @param registeredQueries Precompiled queries (see {@link defineQuery}) exposed as `client.queries`.
 */
export function createDatabaseClient<
  T extends Record<string, AnyTable>,
  Q extends Record<string, RegisteredQuery<Record<string, unknown>>> = Record<never, never>,
>(
  tables: T,
  adapter: DatabaseAdapter,
  manifest: MigrationManifest = { migrations: [] },
  options: DatabaseOpenOptions = {},
  registeredQueries: Q = {} as Q,
): DatabaseClient<T, Q> {
  const create = (
    currentAdapter: DatabaseAdapter,
    expires?: { active: boolean },
  ): DatabaseClient<T, Q> => {
    const assertActive = () => {
      if (expires && !expires.active) throw new Error("Transaction client is no longer active.");
    };
    const effectiveAdapter: DatabaseAdapter = expires
      ? {
          ...(currentAdapter.dialect && { dialect: currentAdapter.dialect }),
          execute(query, queryOptions) {
            assertActive();
            return currentAdapter.execute(query, queryOptions);
          },
          stream<Row>(query: SqlQuery, queryOptions?: QueryOptions) {
            assertActive();
            if (!currentAdapter.stream)
              throw new Error("Streaming is not supported by this adapter.");
            const source = currentAdapter.stream<Row>(query, queryOptions);
            return {
              async *[Symbol.asyncIterator]() {
                assertActive();
                const iterator = source[Symbol.asyncIterator]();
                try {
                  while (true) {
                    assertActive();
                    const part = await iterator.next();
                    if (part.done) return;
                    assertActive();
                    yield part.value;
                  }
                } finally {
                  await iterator.return?.();
                }
              },
            };
          },
          transaction(callback, transactionOptions) {
            assertActive();
            return currentAdapter.transaction(callback, transactionOptions);
          },
        }
      : currentAdapter;
    const clients = Object.fromEntries(
      Object.entries(tables).map(([name, definition]) => [
        name,
        new TableClient(definition, effectiveAdapter, options.telemetry, expires !== undefined),
      ]),
    ) as DatabaseTables<T>;
    const migrations = createMigrationsApi(currentAdapter, manifest);
    return Object.assign(clients, {
      queries: Object.fromEntries(
        Object.entries(registeredQueries).map(([name, query]) => [
          name,
          async (params: Record<string, unknown>, queryOptions?: QueryOptions) => {
            assertActive();
            const compiled = query.compile(params);
            try {
              return (await effectiveAdapter.execute(compiled, queryOptions)).rows;
            } catch (error) {
              throw normalizeDatabaseError(error);
            }
          },
        ]),
      ) as QueryFunctions<Q>,
      migrations: {
        async plan(queryOptions) {
          assertActive();
          return migrations.plan(queryOptions);
        },
        async apply(applyOptions) {
          assertActive();
          return migrations.apply(applyOptions);
        },
        async resolve(id, resolution, queryOptions) {
          assertActive();
          return migrations.resolve(id, resolution, queryOptions);
        },
      } satisfies MigrationsApi,
      transaction: <R>(
        callback: (database: DatabaseClient<T, Q>) => Promise<R>,
        transactionOptions?: TransactionOptions,
      ) =>
        effectiveAdapter.transaction(async (transactionAdapter) => {
          const lifetime = { active: true };
          try {
            return await callback(create(transactionAdapter, lifetime));
          } finally {
            lifetime.active = false;
          }
        }, transactionOptions),
      close: () => {
        assertActive();
        return expires ? Promise.resolve() : (currentAdapter.close?.() ?? Promise.resolve());
      },
    });
  };
  return create(adapter);
}
