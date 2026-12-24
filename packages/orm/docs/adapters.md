# Adapter contract

The runtime and tooling adapters are deliberately separate.

`DatabaseAdapter` is the application execution boundary:

- `execute` accepts parameterized `{ text, values }` and optional cancellation,
  timeout, and prepared-statement name.
- `executeScript` is optional and executes the complete parameter-free SQL script
  supplied by a migration. PostgreSQL ignores multi-statement result sets and
  SQLite uses DatabaseSync.exec. Drivers without this method retain the existing
  execute fallback and must supply complete-script semantics themselves. This is
  a migration boundary; ordinary execute still returns one query result.
- `transaction` owns `BEGIN`, isolation/read-only settings, commit, and
  rollback. It must reject when the database rolls back instead of committing;
  PostgreSQL answers `COMMIT` with `ROLLBACK` after a failed statement. Sibling
  nested transactions on one connection must not overlap: a savepoint rollback
  would remove a sibling's work.
- A query's `signal` cancels it while it runs on PostgreSQL, which takes a
  second connection outside the pool. A query that finishes before the
  cancellation arrives still resolves. SQLite runs synchronously, so there the
  signal is only checked before the query starts, and `timeoutMs` is ignored.
  `isolation` is ignored on SQLite, whose transactions are serializable.
- A nested transaction opened with `readOnly: true` refuses writes until it ends,
  including those made through an outer client meanwhile.
- A SQLite transaction takes the write lock at its first write. One that read
  before it cannot wait for another process's write and fails with `database is
  locked`, whatever the busy timeout. `insertMany` and `upsertMany` read a
  column default for rows that set no columns, so where such a call starts your
  own transaction, make another write before it.
- `session` pins a physical database session. A plain `SET` stays on the
  PostgreSQL connection after it returns to the pool, inside a session or
  outside: use `SET LOCAL` in a transaction, or `RESET` what you set before the
  session ends.
- `migrationLock` holds the dialect lock for the full plan and apply operation:
  PostgreSQL uses an advisory lock and SQLite uses its serialized connection.
- `stream` is optional. Calling `.stream()` fails clearly when the adapter does
  not provide a cursor-backed implementation. A query issued while a stream is
  open must not wait for the stream's consumer. The built-in adapters read the
  remaining rows into memory first.
- `close` is optional and idempotent.

An adapter must pass values to the driver separately from SQL text and never
interpolate application data. Placeholder rendering is dialect-owned.

Table methods and query builders return the type each column builder declares:
`bigInt()` is a `bigint`; `date()`, `timestamp()` and `timestampTz()` are the
string the database writes; and on SQLite `boolean()` is decoded from `1`/`0` and
`numeric()` becomes a string (with no more precision than SQLite stored). The
built-in adapters receive what they need for this on the query options, so a
custom adapter gets the ORM's best conversion of whatever it returns.

Registered queries return adapter values without decoding or coercion. Generated
SQLite row fields use `number | string | Uint8Array | null`: SQLite column
declarations specify affinity rather than enforce a storage class, so even
`numeric`, `bigint`, and `boolean` columns may contain numbers, text, blobs, or
null. The built-in `node:sqlite` adapter uses number reads for integers; it does
not return JavaScript booleans, bigints, or dates to registered queries, where
integers outside the safe JavaScript number range raise an error. Narrow or validate generated fields
before using a specific value type. Generated PostgreSQL fields follow the
standard `pg` parsers described in [PostgreSQL tooling](postgres-tooling.md).

`DatabaseToolingAdapter` is allowed only in tooling:

- `identity` is a stable, non-secret database identity.
- `reset` destroys and recreates only the isolated scratch schema/database.
- `execute` replays migration SQL.
- `introspect` returns the canonical schema snapshot expected by the private CLI implementation.
- `describe` uses PostgreSQL prepared-statement description and returns
  parameter and result metadata without running application data queries.

Set `targetIdentity` and `scratchIdentity` in `database/index.ts`. Tooling
checks these before reset or target migration work and fails closed on a match.
The built-in PostgreSQL driver additionally proves actual target/scratch
separation before reset and owns a pinned scratch workflow session. See
[PostgreSQL tooling](postgres-tooling.md) for destructive reset scope, supported
catalog shapes, conservative query metadata and connection requirements.

Driver errors may pass through the adapter. The ORM normalizes PostgreSQL
constraint, serialization, deadlock, timeout, cancellation, and connection
codes into `DatabaseError`, retaining the original error as `cause`.
