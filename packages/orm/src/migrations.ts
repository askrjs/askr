import type { SqlQuery } from "./sql";
import { assertLockTimeout, UNQUEUED_READ, type UnqueuedReader } from "./migration-options";
import type { DatabaseAdapter, MigrationLockHolder, QueryOptions } from "./adapter";
import { DatabaseError, normalizeDatabaseError } from "./errors";
import { splitStatements } from "./sql-statements";

/** A single migration bundled into a {@link MigrationManifest} by codegen. */
export interface BundledMigration {
  readonly id: string;
  readonly parent: string | null;
  readonly checksum: string;
  readonly sql: string;
  readonly transactional: boolean;
  readonly risk?: "safe" | "review" | "destructive";
}

/** Ordered chain of migrations bundled with a database definition. */
export interface MigrationManifest {
  readonly migrations: readonly BundledMigration[];
}

/** A migration's recorded state in the database's migration ledger. */
export interface AppliedMigration {
  readonly id: string;
  readonly parent: string | null;
  readonly checksum: string;
  readonly state: "applying" | "applied" | "failed";
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly durationMs: number | null;
}

/** A bundled migration not yet applied, as returned in a {@link MigrationPlan}. */
export interface MigrationPlanEntry extends BundledMigration {
  readonly status: "pending";
}

/** Comparison of the bundled manifest against the database's applied migration history. */
export interface MigrationPlan {
  readonly applied: readonly AppliedMigration[];
  readonly pending: readonly MigrationPlanEntry[];
}

/** Progress notification emitted during {@link MigrationsApi.apply}. */
export interface MigrationEvent {
  readonly type: "lock-waiting" | "lock-acquired" | "started" | "applied" | "failed" | "complete";
  readonly migration?: string;
  /** How long the migration took, or how long the lock has been waited for. */
  readonly durationMs?: number;
  /** With `lock-waiting`: who holds the lock, when the database can say. */
  readonly holder?: MigrationLockHolder;
}

/** Options for {@link MigrationsApi.apply}. */
export interface MigrationApplyOptions extends QueryOptions {
  readonly onEvent?: (event: MigrationEvent) => void;
  /** The longest to wait for another runner's lock. Without it the wait has no limit. */
  readonly lockTimeoutMs?: number;
}

/** Result of {@link MigrationsApi.apply}: the ids of migrations applied during that call. */
export interface MigrationApplyResult {
  readonly applied: readonly string[];
}

/** Migration operations exposed on `client.migrations`. */
export interface MigrationsApi {
  /** Compares bundled migrations against applied history without changing the database. */
  plan(options?: QueryOptions): Promise<MigrationPlan>;
  /** Acquires the migration lock and applies all pending migrations in order. */
  apply(options?: MigrationApplyOptions): Promise<MigrationApplyResult>;
  /** Marks a failed or stuck-applying migration as applied or rolled back. */
  resolve(id: string, resolution: "applied" | "rolled-back", options?: QueryOptions): Promise<void>;
}

const LEDGER = '"_askr_migrations"';

const ledgerSql = (ledger: string) =>
  `
CREATE TABLE IF NOT EXISTS ${ledger} (
  "id" text PRIMARY KEY,
  "parent" text,
  "checksum" text NOT NULL,
  "state" text NOT NULL CHECK ("state" IN ('applying', 'applied', 'failed')),
  "started_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" timestamptz,
  "duration_ms" double precision
)`.trim();

const LEDGER_COLUMNS = [
  "id",
  "parent",
  "checksum",
  "state",
  "started_at",
  "finished_at",
  "duration_ms",
];

function validateManifest(manifest: MigrationManifest): void {
  const ids = new Set<string>();
  let parent: string | null = null;
  for (const migration of manifest.migrations) {
    if (ids.has(migration.id)) throw new Error(`Duplicate migration ${migration.id}.`);
    if (migration.parent !== parent) {
      throw new Error(
        `Forked or reordered migration chain at ${migration.id}: expected parent ${parent ?? "<root>"}.`,
      );
    }
    ids.add(migration.id);
    parent = migration.id;
  }
}

/**
 * The ledger's name for the whole run. A migration may `SET search_path`, after which the bare
 * name would mean another schema, so on PostgreSQL it names the schema in force beforehand.
 */
async function ledgerName(adapter: DatabaseAdapter, options: QueryOptions): Promise<string> {
  if (adapter.dialect !== "postgres") return LEDGER;
  const { rows } = await adapter.execute<{ schema: string | null }>(
    { text: `SELECT quote_ident(current_schema()) AS "schema"`, values: [] },
    options,
  );
  const schema = rows[0]?.schema;
  // Without a current schema, creating the ledger reports that none is selected.
  return schema ? `${schema}.${LEDGER}` : LEDGER;
}

/** The columns of the ledger, and whether each one is unique by itself. */
const LEDGER_SHAPE = {
  sqlite: `SELECT c."name" AS "name", EXISTS (SELECT 1 FROM pragma_index_list('_askr_migrations') i WHERE i."unique" = 1 AND i."partial" = 0 AND (SELECT count(*) FROM pragma_index_info(i."name")) = 1 AND (SELECT "name" FROM pragma_index_info(i."name")) = c."name") AS "unique" FROM pragma_table_info('_askr_migrations') c`,
  postgres: `SELECT a.attname AS "name", EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisunique AND i.indpred IS NULL AND i.indnkeyatts = 1 AND i.indkey[0] = a.attnum) AS "unique" FROM pg_attribute a WHERE a.attrelid = to_regclass(quote_ident(current_schema()) || '."_askr_migrations"') AND a.attnum > 0 AND NOT a.attisdropped`,
};

/**
 * Refuses a table of the ledger's name that cannot hold the history, such as one that was only
 * partly created by hand or by a restore. It is left as it is: replacing it could lose history.
 */
async function assertLedgerShape(adapter: DatabaseAdapter, options: QueryOptions): Promise<void> {
  // An adapter that does not name its dialect cannot be asked about its tables.
  if (!adapter.dialect) return;
  const { rows } = await adapter.execute<{ name: string; unique: boolean | number }>(
    { text: LEDGER_SHAPE[adapter.dialect], values: [] },
    options,
  );
  if (rows.length === 0) return;
  const missing = LEDGER_COLUMNS.filter((column) => !rows.some((row) => row.name === column));
  const problem = missing.length
    ? `it lacks ${missing.map((column) => `"${column}"`).join(", ")}`
    : rows.some((row) => row.name === "id" && row.unique)
      ? undefined
      : `"id" is not unique`;
  if (problem)
    throw new Error(
      `The migration ledger "_askr_migrations" is incomplete: ${problem}. If it holds no rows, drop it and run migration apply again. Otherwise restore it from a backup, or repair it by hand.`,
    );
}

async function createLedger(
  adapter: DatabaseAdapter,
  ledger: string,
  options: QueryOptions,
): Promise<readonly AppliedMigration[]> {
  await adapter.execute({ text: ledgerSql(ledger), values: [] }, options);
  await assertLedgerShape(adapter, options);
  return readLedger(adapter, ledger, options);
}

/** A row when the ledger is not where `ledgerSql` would create it. */
const LEDGER_MISSING = {
  sqlite: `SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM sqlite_master WHERE "type" = 'table' AND "name" = '_askr_migrations')`,
  postgres: `SELECT 1 WHERE to_regclass(quote_ident(current_schema()) || '."_askr_migrations"') IS NULL`,
};

/** Reads the history without writing: a database without a ledger has applied nothing. */
async function history(
  adapter: DatabaseAdapter,
  options: QueryOptions,
): Promise<readonly AppliedMigration[]> {
  const text = LEDGER_MISSING[adapter.dialect ?? "postgres"];
  const { rows } = await adapter.execute({ text, values: [] }, options);
  if (rows.length > 0) return [];
  await assertLedgerShape(adapter, options);
  return readLedger(adapter, LEDGER, options);
}

async function readLedger(
  adapter: DatabaseAdapter,
  ledger: string,
  options: QueryOptions,
): Promise<readonly AppliedMigration[]> {
  const result = await adapter.execute<Record<string, unknown>>(
    {
      text: `SELECT "id", "parent", "checksum", "state", "started_at" AS "startedAt", "finished_at" AS "finishedAt", "duration_ms" AS "durationMs" FROM ${ledger} ORDER BY "started_at", "id"`,
      values: [],
    },
    options,
  );
  return result.rows as unknown as readonly AppliedMigration[];
}

// Web Crypto, typed here so that the runtime entry needs neither Node's nor the DOM's types.
const web = globalThis as unknown as {
  readonly crypto: {
    readonly subtle: { digest(name: string, data: Uint8Array): Promise<ArrayBuffer> };
  };
  readonly TextEncoder: new () => { encode(text: string): Uint8Array };
};

async function sha256(text: string): Promise<string> {
  const digest = await web.crypto.subtle.digest("SHA-256", new web.TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Whether a recorded checksum belongs to this migration. A checkout may change line endings, and
 * earlier releases recorded the checksum of the file as it was, with LF or CRLF.
 */
async function sameChecksum(bundled: BundledMigration, recorded: string): Promise<boolean> {
  if (bundled.checksum === recorded) return true;
  const unix = bundled.sql.replaceAll("\r\n", "\n");
  const forms = [bundled.sql, unix, unix.replaceAll("\n", "\r\n")];
  const checksums = await Promise.all(forms.map(sha256));
  // A bundled checksum that matches no form of its SQL was not made from it, so only it counts.
  return checksums.includes(bundled.checksum) && checksums.includes(recorded);
}

async function buildPlan(
  manifest: MigrationManifest,
  applied: readonly AppliedMigration[],
): Promise<MigrationPlan> {
  validateManifest(manifest);
  if (applied.some((entry) => entry.state !== "applied")) {
    const failed = applied.find((entry) => entry.state !== "applied")!;
    throw new Error(
      `Migration ${failed.id} is ${failed.state}; inspect the database and run migration resolve.`,
    );
  }
  if (applied.length > manifest.migrations.length) {
    throw new Error("Target history contains migrations missing from the bundled manifest.");
  }
  for (const [index, entry] of applied.entries()) {
    const bundled = manifest.migrations[index];
    if (!bundled || bundled.id !== entry.id) {
      throw new Error(`Migration history is missing, reordered, or forked at ${entry.id}.`);
    }
    if (bundled.parent !== entry.parent) {
      throw new Error(`Migration ${entry.id} has a different parent than the bundled history.`);
    }
    if (!(await sameChecksum(bundled, entry.checksum))) {
      throw new Error(`Migration ${entry.id} checksum drift detected.`);
    }
  }
  return {
    applied,
    pending: manifest.migrations.slice(applied.length).map((entry) => ({
      ...entry,
      status: "pending" as const,
    })),
  };
}

async function recordState(
  adapter: DatabaseAdapter,
  ledger: string,
  migration: BundledMigration,
  state: AppliedMigration["state"],
  durationMs: number | null,
  options: QueryOptions,
): Promise<void> {
  await adapter.execute(
    {
      text: `INSERT INTO ${ledger} ("id", "parent", "checksum", "state", "started_at", "finished_at", "duration_ms")
VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CASE WHEN $4 = 'applying' THEN NULL ELSE CURRENT_TIMESTAMP END, $5)
ON CONFLICT ("id") DO UPDATE SET "state" = EXCLUDED."state", "finished_at" = EXCLUDED."finished_at", "duration_ms" = EXCLUDED."duration_ms"
WHERE "_askr_migrations"."state" <> 'applied'`,
      values: [migration.id, migration.parent, migration.checksum, state, durationMs],
    },
    options,
  );
}

/**
 * Whether another runner recorded the migration since the plan was made. The lock prevents it,
 * so this guards against a runner that does not take the same one, such as an older release.
 */
async function alreadyApplied(
  transaction: DatabaseAdapter,
  ledger: string,
  migration: BundledMigration,
  options: QueryOptions,
): Promise<boolean> {
  const entry = (await readLedger(transaction, ledger, options)).find(
    (row) => row.id === migration.id,
  );
  if (!entry) return false;
  if (entry.state !== "applied") {
    throw new Error(
      `Migration ${entry.id} is ${entry.state}; inspect the database and run migration resolve.`,
    );
  }
  if (!(await sameChecksum(migration, entry.checksum))) {
    throw new Error(`Migration ${entry.id} checksum drift detected.`);
  }
  return true;
}

/** Returns false when there was nothing left to do. */
async function applyOne(
  adapter: DatabaseAdapter,
  ledger: string,
  migration: BundledMigration,
  options: MigrationApplyOptions,
): Promise<boolean> {
  const started = performance.now();
  const transaction = options.signal === undefined ? {} : { signal: options.signal };
  options.onEvent?.({ type: "started", migration: migration.id });
  if (migration.transactional) {
    const ran = await adapter.transaction(async (inside) => {
      if (await alreadyApplied(inside, ledger, migration, options)) return false;
      await executeScript(inside, migration.sql, options);
      await recordState(inside, ledger, migration, "applied", performance.now() - started, options);
      return true;
    }, transaction);
    if (!ran) return false;
  } else {
    // Its script manages its own transactions, so only the migration lock covers this claim.
    if (await alreadyApplied(adapter, ledger, migration, options)) return false;
    await recordState(adapter, ledger, migration, "applying", null, options);
    try {
      await executeStandalone(adapter, migration.sql, options);
      // What the script did is recorded even if the signal has aborted since.
      await recordState(adapter, ledger, migration, "applied", performance.now() - started, {});
    } catch (error) {
      await recordState(
        adapter,
        ledger,
        migration,
        "failed",
        performance.now() - started,
        {},
      ).catch(() => undefined);
      throw error;
    }
  }
  const durationMs = performance.now() - started;
  options.onEvent?.({ type: "applied", migration: migration.id, durationMs });
  return true;
}

const TRANSACTION_CONTROL = new Set(["abort", "begin", "commit", "end", "rollback", "start"]);

/**
 * Runs a script that has no transaction around it. PostgreSQL still runs a script sent whole as
 * one transaction, which statements such as `CREATE INDEX CONCURRENTLY` refuse. Such a script
 * is sent again one statement at a time, unless it controls transactions itself and so may have
 * committed something already.
 */
async function executeStandalone(
  adapter: DatabaseAdapter,
  sql: string,
  options: QueryOptions,
): Promise<void> {
  try {
    await executeScript(adapter, sql, options);
  } catch (error) {
    const refused =
      adapter.dialect === "postgres" && (error as { readonly code?: unknown }).code === "25001";
    const statements = refused ? splitStatements(sql) : [];
    if (
      statements.length < 2 ||
      statements.some((statement) => TRANSACTION_CONTROL.has(statement.keyword))
    )
      throw error;
    for (const [index, statement] of statements.entries()) {
      try {
        await executeScript(adapter, statement.sql, options);
      } catch (failure) {
        if (options.signal?.aborted) throw failure;
        throw inStatement(failure, index + 1, statements.length);
      }
    }
  }
}

/** Says where a script that was sent one statement at a time stopped. */
function inStatement(failure: unknown, position: number, count: number): DatabaseError {
  const { message, category, cause, code, constraint, table, column } =
    normalizeDatabaseError(failure);
  return new DatabaseError(
    `Statement ${position} of ${count} failed: ${message}. The statements before it stay applied.`,
    {
      category,
      cause,
      ...(code === undefined ? {} : { code }),
      ...(constraint === undefined ? {} : { constraint }),
      ...(table === undefined ? {} : { table }),
      ...(column === undefined ? {} : { column }),
    },
  );
}

async function executeScript(
  adapter: DatabaseAdapter,
  sql: string,
  options: QueryOptions,
): Promise<void> {
  if (adapter.executeScript) await adapter.executeScript(sql, options);
  else await adapter.execute({ text: sql, values: [] }, options);
}

/** Whether a SQLite ledger already records every migration. Other databases always lock. */
async function isSettled(adapter: DatabaseAdapter, manifest: MigrationManifest): Promise<boolean> {
  const reader = adapter as DatabaseAdapter & UnqueuedReader;
  if (adapter.dialect !== "sqlite" || !reader[UNQUEUED_READ]) return false;
  try {
    const ledger: Pick<DatabaseAdapter, "execute"> = {
      async execute<Row>(query: SqlQuery) {
        const rows = reader[UNQUEUED_READ]!(query) as Row[] | undefined;
        if (!rows) throw new Error("The ledger cannot be read without waiting.");
        return { rows, rowCount: rows.length };
      },
    };
    const applied = await readLedger(ledger as DatabaseAdapter, LEDGER, {});
    return (await buildPlan(manifest, applied)).pending.length === 0;
  } catch {
    // No ledger yet, or a migration that is still running: decide under the lock.
    return false;
  }
}

export function createMigrationsApi(
  adapter: DatabaseAdapter,
  manifest: MigrationManifest,
): MigrationsApi {
  validateManifest(manifest);
  return {
    async plan(options = {}) {
      try {
        return await buildPlan(manifest, await history(adapter, options));
      } catch (error) {
        throw normalizeDatabaseError(error);
      }
    },

    async apply(options = {}) {
      if (!adapter.migrationLock) {
        throw new Error("Migration apply requires dialect migration locking support.");
      }
      assertLockTimeout(options.lockTimeoutMs);
      // With nothing to do there is nothing to lock, so a read-only directory is no obstacle.
      if (await isSettled(adapter, manifest)) {
        options.onEvent?.({ type: "complete" });
        return { applied: [] };
      }
      try {
        return await adapter.migrationLock(
          async (session) => {
            options.onEvent?.({ type: "lock-acquired" });
            const applied: string[] = [];
            const ledger = await ledgerName(session, options);
            const plan = await buildPlan(manifest, await createLedger(session, ledger, options));
            for (const migration of plan.pending) {
              try {
                if (await applyOne(session, ledger, migration, options)) applied.push(migration.id);
              } catch (error) {
                options.onEvent?.({ type: "failed", migration: migration.id });
                throw error;
              }
            }
            options.onEvent?.({ type: "complete" });
            return { applied };
          },
          {
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.lockTimeoutMs === undefined
              ? {}
              : { lockTimeoutMs: options.lockTimeoutMs }),
            onWait: (wait) => options.onEvent?.({ type: "lock-waiting", ...wait }),
          },
        );
      } catch (error) {
        throw normalizeDatabaseError(error);
      }
    },

    async resolve(id, resolution, options = {}) {
      const bundled = manifest.migrations.find((entry) => entry.id === id);
      if (!bundled) throw new Error(`Unknown bundled migration ${id}.`);
      const applied = await history(adapter, options);
      const entry = applied.find((candidate) => candidate.id === id);
      if (!entry || entry.state === "applied") {
        throw new Error(`Migration ${id} is not in a failed or applying state.`);
      }
      if (resolution === "rolled-back") {
        await adapter.execute(
          { text: `DELETE FROM "_askr_migrations" WHERE "id" = $1`, values: [id] },
          options,
        );
      } else {
        await recordState(adapter, LEDGER, bundled, "applied", entry.durationMs, options);
      }
    },
  };
}
