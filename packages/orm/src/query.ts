import type { DatabaseAdapter, QueryOptions } from "./adapter";
import {
  LARGE_INTEGER_FIELDS,
  decodeValue,
  holdsLargeIntegers,
  undeclaredValue,
  type DecodedQueryOptions,
} from "./column-values";
import { normalizeDatabaseError } from "./errors";
import { quoteIdentifier } from "./naming";
import { rewritePlaceholders } from "./placeholders";
import type { AnyColumn, AnyTable, ColumnValue, InferRow } from "./schema";
import {
  compileSql,
  isColumnRef,
  type ColumnRef,
  type Expression,
  type SqlFragment,
  type SqlQuery,
  tableRefs,
} from "./sql";

/** A `select()` projection: a map from output column name to a SQL expression. */
export type Selection = Readonly<Record<string, Expression>>;
/** Row shape produced by executing a query with the given {@link Selection}. */
export type SelectionResult<S extends Selection> = Readonly<{
  [K in keyof S]: S[K] extends Expression<infer T> ? T : never;
}>;

/** Column references for a single table alias, keyed by alias then column property name. */
export type References<T extends AnyTable, Alias extends string> = Readonly<
  Record<
    Alias,
    {
      readonly [K in keyof T["$columns"]]: ColumnRef<ColumnValue<T["$columns"][K]>>;
    }
  >
>;

type AnyReferences = Readonly<Record<string, Readonly<Record<string, ColumnRef>>>>;

/** A table (or view) that can be passed to `join`/`leftJoin`/`rightJoin`/`fullJoin`. */
export interface JoinTarget<T extends AnyTable = AnyTable> {
  readonly definition: T;
}

interface JoinState {
  readonly type: "INNER" | "LEFT" | "RIGHT" | "FULL";
  readonly table: AnyTable;
  readonly alias: string;
  readonly on: SqlFragment<boolean>;
}

interface QueryState {
  readonly source: AnyTable;
  readonly sourceAlias: string;
  readonly references: AnyReferences;
  readonly joins: readonly JoinState[];
  readonly selection?: Selection;
  readonly predicates: readonly SqlFragment<boolean>[];
  readonly groups: readonly Expression[];
  readonly having?: SqlFragment<boolean>;
  readonly order: readonly {
    readonly expression: Expression;
    readonly direction: "ASC" | "DESC";
  }[];
  readonly limit?: number;
  readonly offset?: number;
  readonly distinct: boolean;
  readonly ctes: readonly { readonly name: string; readonly query: SqlQuery }[];
}

function qualifiedTable(table: AnyTable): string {
  return `${quoteIdentifier(table.$schema)}.${quoteIdentifier(table.$name)}`;
}

function expressionQuery(expression: Expression): SqlQuery {
  if (isColumnRef(expression)) {
    return {
      text: `${quoteIdentifier(expression.tableAlias)}.${quoteIdentifier(expression.columnName)}`,
      values: [],
    };
  }
  return compileSql(expression);
}

function appendQuery(target: { text: string; values: unknown[] }, query: SqlQuery): void {
  const offset = target.values.length;
  target.text += rewritePlaceholders(query.text, query.values, { offset }).text;
  target.values.push(...query.values);
}

function compileState(
  state: QueryState,
  dialect: DatabaseAdapter["dialect"],
): {
  readonly query: SqlQuery;
  readonly fields: readonly ProjectedField[];
} {
  const output = { text: "", values: [] as unknown[] };
  if (state.ctes.length > 0) {
    output.text += "WITH ";
    state.ctes.forEach((cte, index) => {
      if (index > 0) output.text += ", ";
      output.text += `${quoteIdentifier(cte.name)} AS (`;
      appendQuery(output, cte.query);
      output.text += ")";
    });
    output.text += " ";
  }
  output.text += `SELECT${state.distinct ? " DISTINCT" : ""} `;
  const selection = state.selection ?? state.references[state.sourceAlias]!;
  const fields = Object.entries(selection).map(([alias, expression]) => {
    if (!state.selection) return { alias, column: state.source.$columns[alias] };
    if (!isColumnRef(expression)) return { alias };
    const table =
      expression.tableAlias === state.sourceAlias
        ? state.source
        : state.joins.find((join) => join.alias === expression.tableAlias)?.table;
    const column = Object.values(table?.$columns ?? {}).find(
      (candidate) => candidate.ast.name === expression.columnName,
    );
    return { alias, column };
  });
  Object.entries(selection).forEach(([alias, expression], index) => {
    if (index > 0) output.text += ", ";
    appendQuery(output, expressionQuery(expression));
    output.text += ` AS ${quoteIdentifier(alias)}`;
  });
  output.text += ` FROM ${qualifiedTable(state.source)} AS ${quoteIdentifier(state.sourceAlias)}`;
  for (const join of state.joins) {
    output.text += ` ${join.type} JOIN ${qualifiedTable(join.table)} AS ${quoteIdentifier(join.alias)} ON `;
    appendQuery(output, compileSql(join.on));
  }
  if (state.predicates.length > 0) {
    output.text += " WHERE ";
    state.predicates.forEach((predicate, index) => {
      if (index > 0) output.text += " AND ";
      output.text += "(";
      appendQuery(output, compileSql(predicate));
      output.text += ")";
    });
  }
  if (state.groups.length > 0) {
    output.text += " GROUP BY ";
    state.groups.forEach((group, index) => {
      if (index > 0) output.text += ", ";
      appendQuery(output, expressionQuery(group));
    });
  }
  if (state.having) {
    output.text += " HAVING ";
    appendQuery(output, compileSql(state.having));
  }
  if (state.order.length > 0) {
    output.text += " ORDER BY ";
    state.order.forEach((entry, index) => {
      if (index > 0) output.text += ", ";
      appendQuery(output, expressionQuery(entry.expression));
      output.text += ` ${entry.direction}`;
    });
  }
  if (state.limit !== undefined) {
    if (!Number.isSafeInteger(state.limit) || state.limit < 0) throw new Error("Invalid LIMIT.");
    output.text += ` LIMIT ${state.limit}`;
  }
  if (state.offset !== undefined) {
    if (!Number.isSafeInteger(state.offset) || state.offset < 0) throw new Error("Invalid OFFSET.");
    // SQLite reads OFFSET only after a LIMIT, where -1 is no limit.
    if (dialect === "sqlite" && state.limit === undefined) output.text += " LIMIT -1";
    output.text += ` OFFSET ${state.offset}`;
  }
  return { query: output, fields };
}

interface ProjectedField {
  alias: string;
  column?: AnyColumn | undefined;
}

/** Marks a query whose rows are decoded by these fields. */
function decoded(fields: readonly ProjectedField[], options: QueryOptions): DecodedQueryOptions {
  const big = fields.filter((field) => holdsLargeIntegers(field.column));
  return { ...options, [LARGE_INTEGER_FIELDS]: new Set(big.map((field) => field.alias)) };
}

function mapRow<Row>(
  row: Record<string, unknown>,
  fields: readonly ProjectedField[],
  adapter: DatabaseAdapter,
): Row {
  const sqlite = adapter.dialect === "sqlite";
  return Object.freeze(
    Object.fromEntries(
      fields.map(({ alias, column }) => {
        const value = row[alias];
        return [alias, column ? decodeValue(column, value, sqlite) : undeclaredValue(value)];
      }),
    ),
  ) as Row;
}

/**
 * Immutable, chainable builder for a `SELECT` query against a table. Each method returns a new
 * `SelectQuery`; call {@link execute}, {@link first}, {@link stream}, or {@link toSQL} to run or
 * compile it. Created via {@link tableQuery} or {@link TableClient}.
 */
export class SelectQuery<Row, Refs extends AnyReferences> {
  constructor(
    private readonly adapter: DatabaseAdapter,
    private readonly state: QueryState,
  ) {}

  /** Adds a `WHERE` predicate, ANDed with any existing predicates. */
  where(
    predicate: SqlFragment<boolean> | ((refs: Refs) => SqlFragment<boolean>),
  ): SelectQuery<Row, Refs> {
    const resolved =
      typeof predicate === "function" ? predicate(this.state.references as Refs) : predicate;
    return new SelectQuery(this.adapter, {
      ...this.state,
      predicates: [...this.state.predicates, resolved],
    });
  }

  /** Adds `GROUP BY` expressions. */
  groupBy(
    ...groups: readonly (Expression | ((refs: Refs) => Expression))[]
  ): SelectQuery<Row, Refs> {
    return new SelectQuery(this.adapter, {
      ...this.state,
      groups: [
        ...this.state.groups,
        ...groups.map((group) =>
          typeof group === "function" ? group(this.state.references as Refs) : group,
        ),
      ],
    });
  }

  /** Sets the `HAVING` predicate, replacing any previous one. */
  having(
    predicate: SqlFragment<boolean> | ((refs: Refs) => SqlFragment<boolean>),
  ): SelectQuery<Row, Refs> {
    return new SelectQuery(this.adapter, {
      ...this.state,
      having:
        typeof predicate === "function" ? predicate(this.state.references as Refs) : predicate,
    });
  }

  /** Adds an `ORDER BY` expression, appended after any existing ordering. */
  orderBy(
    expression: Expression | ((refs: Refs) => Expression),
    direction: "asc" | "desc" = "asc",
  ): SelectQuery<Row, Refs> {
    // The direction is SQL text, so an unchecked runtime value could add to the query.
    const keyword = typeof direction === "string" ? direction.toUpperCase() : undefined;
    if (keyword !== "ASC" && keyword !== "DESC")
      throw new TypeError('orderBy direction must be "asc" or "desc".');
    return new SelectQuery(this.adapter, {
      ...this.state,
      order: [
        ...this.state.order,
        {
          expression:
            typeof expression === "function"
              ? expression(this.state.references as Refs)
              : expression,
          direction: keyword,
        },
      ],
    });
  }

  /** Sets `LIMIT`. */
  limit(value: number): SelectQuery<Row, Refs> {
    return new SelectQuery(this.adapter, { ...this.state, limit: value });
  }

  /** Sets `OFFSET`. */
  offset(value: number): SelectQuery<Row, Refs> {
    return new SelectQuery(this.adapter, { ...this.state, offset: value });
  }

  /** Adds `DISTINCT` to the selection. */
  distinct(): SelectQuery<Row, Refs> {
    return new SelectQuery(this.adapter, { ...this.state, distinct: true });
  }

  /** Adds a `WITH <name> AS (...)` common table expression, referencing another query's SQL. */
  with(name: string, query: { toSQL(): SqlQuery }): SelectQuery<Row, Refs> {
    return new SelectQuery(this.adapter, {
      ...this.state,
      ctes: [...this.state.ctes, { name, query: query.toSQL() }],
    });
  }

  /** Sets the projected columns/expressions, replacing the default `SELECT *`. */
  select<const S extends Selection>(
    projection: S | ((refs: Refs) => S),
  ): SelectQuery<SelectionResult<S>, Refs> {
    return new SelectQuery(this.adapter, {
      ...this.state,
      selection:
        typeof projection === "function" ? projection(this.state.references as Refs) : projection,
    });
  }

  /** Starts an `INNER JOIN`; call `.on(...)` on the result to complete it. */
  join<T extends AnyTable, A extends string = T["$name"]>(
    target: JoinTarget<T>,
    options: { readonly as?: A } = {},
  ): PendingJoin<Row, Refs, T, false, A, false> {
    return new PendingJoin(this.adapter, this.state, target.definition, options.as, "INNER");
  }

  /** Starts a `LEFT JOIN`; call `.on(...)` on the result to complete it. */
  leftJoin<T extends AnyTable, A extends string = T["$name"]>(
    target: JoinTarget<T>,
    options: { readonly as?: A } = {},
  ): PendingJoin<Row, Refs, T, true, A, false> {
    return new PendingJoin(this.adapter, this.state, target.definition, options.as, "LEFT");
  }

  /** Starts a `RIGHT JOIN`; call `.on(...)` on the result to complete it. */
  rightJoin<T extends AnyTable, A extends string = T["$name"]>(
    target: JoinTarget<T>,
    options: { readonly as?: A } = {},
  ): PendingJoin<Row, Refs, T, false, A, true> {
    return new PendingJoin(this.adapter, this.state, target.definition, options.as, "RIGHT");
  }

  /** Starts a `FULL JOIN`; call `.on(...)` on the result to complete it. */
  fullJoin<T extends AnyTable, A extends string = T["$name"]>(
    target: JoinTarget<T>,
    options: { readonly as?: A } = {},
  ): PendingJoin<Row, Refs, T, true, A, true> {
    return new PendingJoin(this.adapter, this.state, target.definition, options.as, "FULL");
  }

  /** Compiles the query to SQL text and parameter values without executing it. */
  toSQL(): SqlQuery {
    return compileState(this.state, this.adapter.dialect).query;
  }

  /** Compiles and runs the query, returning all matching rows. */
  async execute(options: QueryOptions = {}): Promise<readonly Row[]> {
    const compiled = compileState(this.state, this.adapter.dialect);
    try {
      const result = await this.adapter.execute<Record<string, unknown>>(
        compiled.query,
        decoded(compiled.fields, options),
      );
      return result.rows.map((row) => mapRow<Row>(row, compiled.fields, this.adapter));
    } catch (error) {
      throw normalizeDatabaseError(error);
    }
  }

  /** Runs the query with `LIMIT 1` and returns the first row, or `null` if none match. */
  async first(options: QueryOptions = {}): Promise<Row | null> {
    return (await this.limit(1).execute(options))[0] ?? null;
  }

  /** Compiles the query once and returns a reusable {@link PreparedQuery} using a named prepared statement. */
  prepare(name: string): PreparedQuery<Row> {
    const compiled = compileState(this.state, this.adapter.dialect);
    return {
      name,
      toSQL: () => compiled.query,
      execute: async (options = {}) => {
        try {
          const result = await this.adapter.execute<Record<string, unknown>>(
            compiled.query,
            decoded(compiled.fields, { ...options, preparedName: name }),
          );
          return result.rows.map((row) => mapRow<Row>(row, compiled.fields, this.adapter));
        } catch (error) {
          throw normalizeDatabaseError(error);
        }
      },
    };
  }

  /** Compiles and runs the query, yielding rows as they arrive. Requires adapter streaming support. */
  stream(options: QueryOptions = {}): AsyncIterable<Row> {
    if (!this.adapter.stream) {
      throw new Error("This database adapter does not support streaming.");
    }
    const compiled = compileState(this.state, this.adapter.dialect);
    const adapter = this.adapter;
    const source = this.adapter.stream<Record<string, unknown>>(
      compiled.query,
      decoded(compiled.fields, options),
    );

    return {
      async *[Symbol.asyncIterator]() {
        try {
          for await (const row of source) {
            yield mapRow<Row>(row, compiled.fields, adapter);
          }
        } catch (error) {
          throw normalizeDatabaseError(error);
        }
      },
    };
  }
}

type JoinedRefs<
  Refs extends AnyReferences,
  T extends AnyTable,
  Alias extends string,
  Nullable extends boolean,
> = Refs &
  Readonly<
    Record<
      Alias,
      {
        readonly [K in keyof T["$columns"]]: ColumnRef<
          ColumnValue<T["$columns"][K]> | (Nullable extends true ? null : never)
        >;
      }
    >
  >;

type NullableReferences<Refs extends AnyReferences> = {
  readonly [Alias in keyof Refs]: {
    readonly [K in keyof Refs[Alias]]: Refs[Alias][K] extends ColumnRef<infer Value>
      ? ColumnRef<Value | null>
      : never;
  };
};

type ExistingJoinRefs<Refs extends AnyReferences, Nullable extends boolean> = Nullable extends true
  ? NullableReferences<Refs>
  : Refs;

/** A join with a target table chosen but no `ON` condition yet; returned by `SelectQuery`/`JoinedQuery` join methods. */
export class PendingJoin<
  _Row,
  Refs extends AnyReferences,
  T extends AnyTable,
  Nullable extends boolean,
  Alias extends string,
  ExistingNullable extends boolean,
> {
  private readonly alias: Alias;

  constructor(
    private readonly adapter: DatabaseAdapter,
    private readonly state: QueryState,
    private readonly table: T,
    alias: Alias | undefined,
    private readonly type: JoinState["type"],
  ) {
    this.alias = (alias ?? table.$name) as Alias;
    if (this.alias in state.references) {
      throw new Error(`Duplicate table alias ${this.alias}; self-joins require an explicit alias.`);
    }
  }

  /** Completes the join with an `ON` predicate, returning a {@link JoinedQuery}. */
  on(
    predicate: (
      refs: JoinedRefs<ExistingJoinRefs<Refs, ExistingNullable>, T, Alias, Nullable>,
    ) => SqlFragment<boolean>,
  ): JoinedQuery<JoinedRefs<ExistingJoinRefs<Refs, ExistingNullable>, T, Alias, Nullable>> {
    const references = {
      ...this.state.references,
      [this.alias]: tableRefs(this.table, this.alias),
    };
    const on = predicate(
      references as JoinedRefs<ExistingJoinRefs<Refs, ExistingNullable>, T, Alias, Nullable>,
    );
    const { selection: _selection, ...stateWithoutSelection } = this.state;
    return new JoinedQuery(this.adapter, {
      ...stateWithoutSelection,
      references,
      joins: [...this.state.joins, { type: this.type, table: this.table, alias: this.alias, on }],
    });
  }
}

/** A query with one or more completed joins; supports further joins or a final `select()`. */
export class JoinedQuery<Refs extends AnyReferences> {
  constructor(
    private readonly adapter: DatabaseAdapter,
    private readonly state: QueryState,
  ) {}

  /** Sets the projected columns/expressions across the joined tables. */
  select<const S extends Selection>(
    projection: S | ((refs: Refs) => S),
  ): SelectQuery<SelectionResult<S>, Refs> {
    return new SelectQuery(this.adapter, {
      ...this.state,
      selection:
        typeof projection === "function" ? projection(this.state.references as Refs) : projection,
    });
  }

  /** Starts an additional `INNER JOIN`; call `.on(...)` on the result to complete it. */
  join<T extends AnyTable, A extends string = T["$name"]>(
    target: JoinTarget<T>,
    options: { readonly as?: A } = {},
  ): PendingJoin<never, Refs, T, false, A, false> {
    return new PendingJoin(this.adapter, this.state, target.definition, options.as, "INNER");
  }

  /** Starts an additional `LEFT JOIN`; call `.on(...)` on the result to complete it. */
  leftJoin<T extends AnyTable, A extends string = T["$name"]>(
    target: JoinTarget<T>,
    options: { readonly as?: A } = {},
  ): PendingJoin<never, Refs, T, true, A, false> {
    return new PendingJoin(this.adapter, this.state, target.definition, options.as, "LEFT");
  }

  /** Starts an additional `RIGHT JOIN`; call `.on(...)` on the result to complete it. */
  rightJoin<T extends AnyTable, A extends string = T["$name"]>(
    target: JoinTarget<T>,
    options: { readonly as?: A } = {},
  ): PendingJoin<never, Refs, T, false, A, true> {
    return new PendingJoin(this.adapter, this.state, target.definition, options.as, "RIGHT");
  }

  /** Starts an additional `FULL JOIN`; call `.on(...)` on the result to complete it. */
  fullJoin<T extends AnyTable, A extends string = T["$name"]>(
    target: JoinTarget<T>,
    options: { readonly as?: A } = {},
  ): PendingJoin<never, Refs, T, true, A, true> {
    return new PendingJoin(this.adapter, this.state, target.definition, options.as, "FULL");
  }
}

/** A query compiled once for repeated execution, using a named prepared statement server-side. */
export interface PreparedQuery<Row> {
  readonly name: string;
  toSQL(): SqlQuery;
  execute(options?: QueryOptions): Promise<readonly Row[]>;
}

/** Builds the default `SelectQuery` (`SELECT * FROM <table>`) that {@link TableClient} query methods delegate to. */
export function tableQuery<T extends AnyTable>(
  adapter: DatabaseAdapter,
  definition: T,
): SelectQuery<InferRow<T>, References<T, T["$name"]>> {
  const alias = definition.$name;
  return new SelectQuery(adapter, {
    source: definition,
    sourceAlias: alias,
    references: { [alias]: tableRefs(definition, alias) },
    joins: [],
    predicates: [],
    groups: [],
    order: [],
    distinct: false,
    ctes: [],
  });
}
