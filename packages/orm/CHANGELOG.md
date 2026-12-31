# Changelog

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

### Behavior changes

- Return the types that column builders declare from table methods and query builders, and give them to column codecs:
  - `bigInt()` is a `bigint` on both databases. PostgreSQL returned a string and SQLite a number, which failed past 2^53. Convert with `Number(value)` where a number is wanted, and remember that `JSON.stringify` rejects a `bigint`.
  - `date()`, `timestamp()` and `timestampTz()` are the string the database writes, such as `2026-03-01` or `2026-03-01 12:00:00+00`, on both. PostgreSQL returned a `Date`, which moved a `date` with the process time zone. Use `new Date(value)` where a `Date` is wanted.
  - On SQLite, `boolean()` is `true` or `false` instead of `1` or `0`, and `numeric()` is a string instead of a number.

  Registered queries and `sql` expressions still return what the driver reads.

- Refuse writes in a SQLite transaction opened with `readOnly: true`, and in a nested one on both databases. They were committed.
- Cancel a running PostgreSQL query when its `signal` aborts, over a second connection outside the pool. The query ran to its end before. A query that finishes before the cancellation arrives still resolves.

### Fixed

- Write nothing from `migrations.plan()` and `migration status`. They created the ledger table, and two first plans at once failed on PostgreSQL with `duplicate key value violates unique constraint`.
- Close the PostgreSQL connection that `apply()` used instead of returning it to the pool. A `SET` in a migration stayed in effect for later queries. A `SET` in your own `session()` still stays on the pooled connection; use `SET LOCAL` in a transaction, or `RESET` it.
- Generate PostgreSQL views in dependency order when an array string holds a `]`.
- Wait for another process's write in a SQLite `insertMany` or `upsertMany` whose first rows set no columns. It failed with `database is locked` despite a busy timeout.
- Bind JavaScript booleans on SQLite, as `1` and `0`. Writing or comparing a `boolean()` column with `true` or `false` threw.
- Give an expired `timeoutMs`, and an `AbortSignal.timeout()`, the `timeout` error category.
- Do not start a SQLite transaction whose `signal` has already aborted.
- Generate PostgreSQL migrations that change, drop or add a column default, or add a foreign key to an existing column. A change that cannot be generated now names the table, column and attribute that differ.
- Generate PostgreSQL views in the order they select from each other. A view that selected from a view with a later name could not be generated.
- Run a non-transactional PostgreSQL migration that holds several statements which cannot share a transaction, such as two `CREATE INDEX CONCURRENTLY`. Its statements are then sent one at a time, and an error says which one failed.
- Ignore line endings in migration checksums, so a CRLF checkout of an applied migration no longer reports checksum drift. Checksums already recorded stay valid. If your migration files have CRLF line endings, run `generate` once to refresh `database/generated.ts`.
- Reject `client.queries.*` calls with `DatabaseError`, like the table methods. They rejected with the driver's error, which stays on `cause`.
- Treat `or()` with no predicates as false, and run `offset()` without `limit()` on SQLite. Both produced SQL that the database rejected. An empty `and()` is still rejected, so that a lost filter cannot match every row.
- Split wide `insertMany` and `upsertMany` batches to SQLite's limit of 32,766 parameters. Batches of 1,000 rows with more than 32 columns failed with `too many SQL variables`.
- Keep the PostgreSQL migration ledger in its schema when a migration sets `search_path`.
  `apply()` failed with `relation "_askr_migrations" does not exist`, or wrote to another schema's ledger.
- Say what is wrong with a `_askr_migrations` table that lacks a ledger column or a unique `id`,
  and what to do. It is left as it is. `apply()` and `plan()` failed with a database error
  about a column, or `apply()` only after running a migration.
- Compare the direction, null order, operator class and collation of PostgreSQL index keys, and
  write them into generated migrations. Earlier releases dropped them: `index(["a DESC"])`
  generated an index on `(a)` and reported it in sync. `generate` and `validate` now report such
  an index. To fix it, take the words out of the key, run `migration create`, write SQL in the
  new migration that drops the index and creates it again with them, for example
  `DROP INDEX "i"; CREATE INDEX "i" ON "t" (a DESC);`, put the words back in the key, and run
  `generate`. Where the index in the database has words that the definition lacks, add them to the
  key instead.

## 0.8.0 - 2026-12-23

### Security

- Always bind object values as parameters, and reject an unsupported `sql.literal()` value or `orderBy()` direction. Applications that pass untrusted JSON to query builders should upgrade. Build column references with `columnRef()`; a hand-written object with the same fields is now a bound value.

### Behavior changes

- Read PostgreSQL histories that have what a definition cannot declare, such as `ON DELETE CASCADE`, deferrable constraints or column collations, instead of refusing them. Each is reported as a warning. `generate` stops before a change that would drop or alter one.
- Wait for the PostgreSQL migration lock by asking for it repeatedly instead of blocking on it. `statement_timeout` and `lock_timeout` no longer end the wait; set `lockTimeoutMs`, or `--lock-timeout-ms` in the CLI, or pass `signal`. A limit that is negative or not finite is rejected. `migration apply` also waits for a running apply before it prints its plan.
- Report a `lock-waiting` event, and print it in the CLI, while another runner holds the migration lock. Code that switches over every `MigrationEvent` type needs the new one.
- Lock SQLite migrations with a `<database>.migration-lock` file beside the database. A lock file that cannot be written is refused, and `apply()` with nothing pending takes no lock. A non-transactional migration that leaves a transaction open now fails, and foreign keys are switched on again after it.
- Compare the whole SQLite structure in `generate` and `validate`. A migration history with an index, check, unique constraint, foreign key or generated column that the definition does not declare is now reported. Earlier releases did not look at them.
- Warn, without failing, about SQLite clauses a definition cannot declare: collations, `STRICT`, `WITHOUT ROWID`, `AUTOINCREMENT`, `DESC` keys, foreign key actions, deferred, composite and second foreign keys, conflict clauses, virtual generated columns, virtual tables, view column lists and type names no column builder writes. `runDatabaseCli` accepts `onWarning`, and `--json` results list them.
- Refuse to generate a SQLite migration that adds a stored generated column, or a column whose default is not a constant. It needs a table rebuild; `ADD COLUMN` failed on a table with rows.
- Read database URLs and paths when they are first needed, and keep a SQLite path once read. `sqlite()` without a filename no longer throws when `DATABASE_PATH` is unset; opening the database does. SQLite `generate` and `validate` no longer need it.
- Read the rest of a stream into memory when a query needs its connection. This includes a read inside a SQLite transaction, which previously did not buffer the stream.
- Reject `NaN` and infinity as the value of a SQLite `json` column. They were stored as NULL and as text.
- Roll back at once when a transaction callback rejects, on both databases: nested callbacks still running can no longer use their transaction (the root client still works), and queued nested transactions reject.
- Run sibling nested PostgreSQL transactions one after the other, as SQLite already did, and wait for nested transactions before committing the outer one. A nested transaction that waits for a later sibling to do something no longer finishes.
- Read SQLite `json` text that an earlier version stored as a string, such as `"123"`, `"true"` or `"null"`, as the number, boolean or `null` it spells. When upgrading, rewrite rows that must stay strings, for example with `UPDATE t SET c = json_quote(c) WHERE ...`.
- Parse SQLite `json` columns without a codec when reading them, and serialize what you write to them. Code that stringified or parsed these values itself should stop. A codec on such a column still receives the stored text.
- Serialize what you write to a PostgreSQL `json` or `jsonb` column without a codec. A string that already holds JSON is now stored as a JSON string; pass the value itself instead.
- Treat `undefined` as omitted in `insert`, `insertMany`, `update`, `upsert` and `upsertMany`. It previously wrote NULL. Pass `null` to write NULL.
- Keep the columns an `upsertMany` row leaves out. Rows with different columns previously reset them to their defaults. Such a chunk now runs one statement per run of matching rows, in a transaction.

### Fixed

- Import a database module without `DATABASE_SHADOW_URL`, or with no database URL set at all. Only `generate`, `validate` and `migration create` need the shadow database, and their error says what it is for.
- Generate and validate a SQLite schema that has a view. Both reported that the schema did not match.
- Generate and validate SQLite schemas with `uuid`, boolean, timestamp and JSON columns, camelCase properties, check constraints, foreign keys, composite keys, generated columns, indexes and expression defaults, and name what differs when they do not match.
- Create no migration for a definition with no tables or views.
- Let several runners apply a `CREATE INDEX CONCURRENTLY` migration at once. They deadlocked, which could leave the index invalid and the migration marked as failed. An aborted `apply()` also stops waiting for the lock.
- Apply each SQLite migration once when several processes apply together. A migration could run twice, or runners failed with `database is locked`.
- Keep the process running when PostgreSQL ends a new connection at once, and reject the call that was waiting for it.
- Reject work waiting on a PostgreSQL connection that is lost while a stream is open, and return the pool to service. It waited for ever.
- Reject a PostgreSQL transaction whose commit was rolled back because the callback caught a statement error. It previously reported success. The error keeps the statement error as its `cause`, with its category and code.
- Run a query issued while a stream is open, such as one inside `for await`, instead of hanging. The stream first reads its remaining rows into memory when the connection is needed.
- Keep the rows of a nested transaction when a sibling nested transaction fails on PostgreSQL. A nested transaction waiting for its turn now honors its abort signal on both databases.
- Store arrays, strings and every other JSON value in PostgreSQL `json` and `jsonb` columns. An empty array was stored as `{}`.
- Store and read JSON values in SQLite `json` columns. Objects and arrays could not be written, and reads returned the stored text.
- Stop passing `null` to column codecs. `get()` and `returning` no longer decode a NULL column, and writing `null` no longer calls `encode`.
- Keep the process running when an idle pooled PostgreSQL connection fails.
- Reject an object value that SQLite cannot bind. As the first value of a statement it was read as named parameters, which could shift the other values into the wrong columns.
- Accept `preparedName` for a bulk write that needs several statements, by running those without a name.
- Return the stored row from `upsert` and `upsertMany` when a row sets only its key and rows are requested.

### Changed

- Refresh the `tsx` dependency to 4.23.16.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.
- Supply the PostgreSQL pool types used by `@askrjs/orm/postgres` so consumers can typecheck with just the two documented driver peers.

## 0.5.2 - 2026-11-28

### Fixed

- Correct SQLite write isolation, bulk defaults, and projected column decoding.

## 0.5.1 - 2026-11-01

### Changed

- Refresh the `tsx` runtime dependency to 4.23.15. No public API changes.

### Development

- Move first-party build and test tooling to Vite+ 1.4 and Vitest 5, and update
  TypeScript 6 compatibility, Node types, PostgreSQL adapter test dependencies,
  and package linting tools.

## 0.5.0 - 2026-10-12

### Breaking

- Curate the root to 68 names and the tooling subpath to its single runDatabaseCli
  bridge. Remove 54 named exports and sql.key. Replace direct client construction
  with defineDatabase/open; use sql.identifier/literal/unsafe and defineQuery for
  their canonical contracts. Every removed name has migration guidance in
  docs/0.5.0-api.md. Retain all five export-map keys and optional PostgreSQL peers.

### Added

- Optional DatabaseAdapter.executeScript for complete migration scripts; custom
  drivers without it keep the existing execute fallback. PostgreSQL and SQLite
  implementations execute driver-owned scripts without splitting semicolons.
- Exact packed runtime/declaration checks, removed-import and private-path checks,
  optional-peer isolation/minimum installs, and real-adapter value parity probes.

### Fixed

- Generate SQLite registered-query fields as native number/string/blob/null
  unions instead of PostgreSQL numeric strings and booleans. SQLite affinities
  permit mixed storage classes; callers must narrow generated fields before use.
- SQLite migration execution no longer drops all statements after the first.
- PostgreSQL migration scripts no longer fail when the driver returns multiple
  result sets.
- Failed SQLite rollback closes and quarantines the adapter, rolls back remaining
  writes and releases shared-file ownership before a new connection recovers.
- PostgreSQL failed rollback/advisory unlock discards poisoned pooled connections
  while preserving the primary operation error; failed statement deallocation
  still releases and discards the owned client.
- Update compatible development tooling to audited versions and add TypeScript 6 compiler-API audits alongside the TypeScript 7 gate and pin
  the matching coverage provider.

- Load CLI database entries through file URLs so Windows drive paths and reserved
  URL characters in project directories remain filesystem paths.

- Transaction-owned migration plan/apply/resolve handles now reject use after
  their transaction ends, before any SQL can run on a released connection.

- Complete PostgreSQL scratch reset with an actual database separation check,
  session-owned workflow lock, normalized catalog introspection and protocol-only
  query description. Unequal URL strings alone no longer authorize reset.
- Normalize the desired PostgreSQL schema inside rollback-only scratch DDL,
  preserving native type/default/expression semantics without comparing codecs
  or application property names to database columns.
- Quote enum type/schema names, emit one composite primary key, and defer initial
  foreign keys until their referenced tables exist.
- Generate conservative nullable query results and standard PostgreSQL parser
  types (int8/numeric strings, timestamp/date Date, unknown unsupported types).
- Gate real and normally installed generation/validation/no-op workflows against
  isolated PostgreSQL 16, 17 and 18 scratch databases.

### Candidate verification

- The exact promotion candidate on PR #58 passes the Linux, macOS and Windows
  package gates, PostgreSQL 16–18 integration and installed-generation checks,
  and CodeQL. Tag creation and npm publication run through the main-branch
  package workflow.
