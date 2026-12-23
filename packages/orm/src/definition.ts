import type { DatabaseAdapter, DatabaseDriver, DatabaseOpenOptions } from "./adapter";
import { createDatabaseClient, type DatabaseClient } from "./client";
import type { MigrationManifest } from "./migrations";
import type { AnyTable, EnumDefinition, ViewDefinition } from "./schema";
import type { RegisteredQuery } from "./registered-query";

/** Administrative connection used by tooling (migrations, schema diffing) against a database. */
export interface DatabaseToolingAdapter {
  readonly identity: string;
  reset(): Promise<void>;
  execute(sql: string): Promise<void>;
  introspect(): Promise<unknown>;
  describe(
    sql: string,
    parameterNames: readonly string[],
  ): Promise<{
    readonly parameters: readonly string[];
    readonly columns: readonly {
      readonly name: string;
      readonly dataType: string;
      readonly nullable: boolean;
    }[];
  }>;
  close?(): Promise<void>;
}

/** Result of {@link defineDatabase}: the tables, dialect, and everything needed to open a client. */
export interface DatabaseDefinition<
  T extends Record<string, AnyTable>,
  Q extends Record<string, RegisteredQuery<Record<string, unknown>>> = Record<never, never>,
> {
  readonly kind: "database";
  readonly tables: T;
  readonly dialect: DatabaseDriver["dialect"];
  readonly queries: Q;
  readonly enums: readonly EnumDefinition<string>[];
  readonly views: readonly ViewDefinition[];
  readonly targetIdentity?: string;
  readonly scratchIdentity?: string;
  readonly target: () => Promise<DatabaseAdapter>;
  readonly scratch: () => Promise<DatabaseToolingAdapter>;
  readonly manifest?: MigrationManifest;
  open(target?: "target", options?: DatabaseOpenOptions): Promise<DatabaseClient<T, Q>>;
}

/** Codegen output (schema identity, bundled migrations, precompiled queries) passed to {@link defineDatabase}. */
export interface GeneratedDatabaseArtifact {
  readonly schemaIdentity?: string;
  readonly manifest?: MigrationManifest;
  readonly queries?: Readonly<Record<string, unknown>>;
}

/** Options accepted by {@link defineDatabase}. */
export interface CleanDatabaseOptions<
  T extends Record<string, AnyTable>,
  Q extends Record<string, RegisteredQuery<Record<string, unknown>>> = Record<never, never>,
> {
  readonly driver: DatabaseDriver;
  readonly tables: T;
  readonly queries?: Q;
  readonly generated?: GeneratedDatabaseArtifact;
  readonly enums?: readonly EnumDefinition<string>[];
  readonly views?: readonly ViewDefinition[];
}

/**
 * Declares a database's tables, enums, views, and driver, validating that every column is
 * compatible with the driver's dialect.
 *
 * @throws If a SQLite driver is given enums, or a table column requires a different dialect.
 */
export function defineDatabase<
  const T extends Record<string, AnyTable>,
  const Q extends Record<string, RegisteredQuery<Record<string, unknown>>> = Record<never, never>,
>(options: CleanDatabaseOptions<T, Q>): DatabaseDefinition<T, Q> {
  assertDialectCompatibility(options.driver.dialect, options.tables, options.enums ?? []);
  const queries = options.queries ?? ({} as Q);
  const definition: DatabaseDefinition<T, Q> = {
    kind: "database",
    dialect: options.driver.dialect,
    tables: options.tables,
    queries,
    enums: options.enums ?? [],
    views: options.views ?? [],
    target: () => options.driver.open(),
    scratch: () => options.driver.shadow(),
    ...(options.generated?.manifest === undefined ? {} : { manifest: options.generated.manifest }),
    async open(_target = "target", openOptions = {}) {
      return createDatabaseClient(
        options.tables,
        await options.driver.open(),
        options.generated?.manifest,
        openOptions,
        queries,
      );
    },
  };
  // A driver's identity can be read from the environment, so it is forwarded, never read here.
  forward(definition, "targetIdentity", options.driver, "targetIdentity");
  forward(definition, "scratchIdentity", options.driver, "shadowIdentity");
  return definition;
}

function forward(
  target: object,
  name: string,
  driver: DatabaseDriver,
  source: "targetIdentity" | "shadowIdentity",
): void {
  if (source in driver)
    Object.defineProperty(target, name, { enumerable: true, get: () => driver[source] });
}

function assertDialectCompatibility(
  dialect: DatabaseDriver["dialect"],
  tables: Record<string, AnyTable>,
  enums: readonly EnumDefinition<string>[],
): void {
  if (dialect === "sqlite" && enums.length > 0) {
    throw new Error("PostgreSQL enums cannot be used by a SQLite database definition.");
  }
  for (const table of Object.values(tables)) {
    for (const column of Object.values(table.$columns)) {
      if (column.ast.dialect && column.ast.dialect !== dialect) {
        throw new Error(
          `${table.$name}.${column.ast.name} requires the ${column.ast.dialect} dialect.`,
        );
      }
    }
  }
}
