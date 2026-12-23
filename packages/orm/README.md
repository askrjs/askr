# `@askrjs/orm`

SQL-shaped data access for PostgreSQL 16–18 and SQLite on Node 26 or newer.

This package keeps a deliberately narrow surface: it has no identity map, lazy
loading, relation includes, nested writes, startup migration, or rollback
migrations.

## Define one database

```ts
import {
  defineDatabase,
  defineQuery,
  escapeLikePattern,
  like,
  table,
  text,
  uuid,
} from "@askrjs/orm";
import { postgres } from "@askrjs/orm/postgres";
import { generated } from "./generated.js";

const users = table("users", {
  id: uuid().primaryKey(),
  email: text().notNull().unique(),
});

const byEmail = defineQuery<{ email: string }>("users.by-email")`
  SELECT id, email FROM users WHERE email = ${"email"}
`;

export const database = defineDatabase({
  driver: postgres(),
  tables: { users },
  queries: { byEmail },
  generated,
});
```

Importing and defining a database reads no environment variable. `postgres()`
reads `DATABASE_URL` when something first needs the application database, and
`DATABASE_SHADOW_URL` only for `generate`, `validate` and `migration create`,
which erase and rebuild that disposable database. PostgreSQL
support has optional `pg` and `pg-query-stream` peers, so root and SQLite-only
imports do not load them. Use `sqlite()` from `@askrjs/orm/sqlite`; it reads
`DATABASE_PATH` when the database is first used, keeps it, accepts an explicit filename,
and always uses an isolated in-memory shadow database.

Definitions validate dialect-specific columns before a connection is opened.
Every database selects exactly one dialect and owns an independent migration
history.

## Runtime

```ts
const db = await database.open();

await db.users.get(userId);
await db.users.insert({ id: userId, email });
await db.users.insert({ id: userId, email }, { returning: "row" });
await db.users.insertMany(rows, { returning: "rows" });
await db.users.update(userId, { email });
await db.users.delete(userId);
await db.users.upsert({ id: userId, email });
await db.users.upsertMany(rows);

const rows = await db.queries.byEmail({ email });

const search = `%${escapeLikePattern(userInput)}%`;
const matches = await db.users.where(({ users }) => like(users.email, search)).execute();
```

A column codec never receives `null`: NULL is written and read as `null`.

A `json` or `jsonb` column takes any JSON value on both databases: the ORM
serializes it, so a string is stored as a JSON string, not parsed as JSON text,
and `null` writes SQL NULL. A `bigint` is written as a JSON number with all its
digits, and reads back as a `number`. A `NaN` or infinity as the whole value is
rejected; inside an object or array it is written as `null`, as `JSON.stringify`
does.
SQLite stores the text and the ORM parses it when the
column is read; text that is not JSON is returned as it is.

A codec on a JSON column exchanges different database values with each driver.
On PostgreSQL `decode` receives the parsed value, and `encode` may return a JSON
value or text it serialized itself (a returned string is read as JSON text). On
SQLite `decode` receives the stored text and `encode` must return that text. To
use one codec with both, encode with `JSON.stringify` and parse in `decode` only
when the value is a string.

Values in predicates, `sql` templates and registered queries are bound as given
and their results are not parsed, so pass `JSON.stringify(value)` when comparing
a JSON column.

Writes treat `undefined` as omitted; pass `null` to write NULL. An upsert that
finds an existing row leaves its omitted columns unchanged. `upsertMany()` groups
neighboring rows that set the same columns into one statement, so order mixed
rows by shape when a batch is large.

Composite primary keys accept only key objects; single-column keys also accept
their scalar value. Writes return status by default. Ordinary promises are the
non-atomic coordination mechanism; use `db.transaction(...)` when operations
must be atomic. Nested transactions use savepoints, and a transaction client
throws after its callback completes. Sibling nested transactions run one after
the other, so one that waits for a later sibling to do something never finishes.
Statements and streams do not queue: inside a nested callback use the nested
client, because a statement on the outer client belongs to the open savepoint and
is rolled back with it. A nested transaction still waiting for its turn rejects
when its `signal` aborts.

A callback that resolves commits or releases only after the nested transactions
it started have finished, so their writes stay inside; one that never settles
keeps the transaction open. A callback that rejects does not wait: it rolls back
at once and rejects with its own error, and later statements from nested
callbacks that are still running, and nested transactions still queued, reject
because the transaction has ended.

PostgreSQL aborts a transaction when a
statement in it fails, so catching that error does not save the transaction:
`transaction()` rejects with the statement error as its `cause`. Run a statement
that may fail in a nested transaction to continue after it. If rollback cleanup itself fails, the
original callback error remains the error surfaced to the caller. Failed
PostgreSQL cleanup discards the pooled connection; failed SQLite rollback
quarantines the adapter and closes its database. If physical close fails, explicit
close retries cleanup. Open a new SQLite adapter before retrying application work.

`escapeLikePattern()` escapes `\\`, `%`, and `_` for literal-text searches.
`like()` and `ilike()` bind the pattern and emit the matching `ESCAPE '\\'`
clause; `ilike()` is PostgreSQL-only.

Read builders are immutable and parameterized, support typed projections and
joins, and expose preparation, streaming, and `toSQL()`. Dynamic identifiers
must use the identifier API; arbitrary SQL requires the explicit unsafe
boundary.

### Queries while a stream is open

You can query, write and open transactions inside `for await` over `stream()`.
A stream reads rows as you consume them only while nothing else needs its
connection. When something does, the ORM first reads all remaining rows into
memory, then runs the other operation. The stream still yields the rows it
selected, and does not see the later writes.

A connection is needed by any statement in the same PostgreSQL transaction or
session, by any statement on a SQLite connection (also from unrelated callers),
and, outside a transaction on PostgreSQL, by a request that finds the pool
exhausted. In these cases memory grows with the number of unread rows, as it does
with `execute()`. To keep memory bounded for a large result, read it in pages
with `limit()` and a key predicate. As a guide, one query at the start of a
200,000-row stream of short rows holds about 60 MiB on SQLite and 25 MiB on
PostgreSQL, against under 1 MiB without the query.

## Tooling and migrations

```text
askr add database postgres
askr add database sqlite
askr database generate
askr database validate
askr database migration plan
askr database migration apply --yes
```

PostgreSQL generated-artifact tooling uses a disposable scratch database and
proves actual separation from the target before reset. It normalizes supported
catalog shapes and describes query results without executing application queries.
See [PostgreSQL tooling](docs/postgres-tooling.md) for reset scope, supported
objects, conservative result types and connection requirements. Native and
installed PostgreSQL 16–18 CI lanes qualify the workflow. Complete coordinated
0.5.0 candidate qualification and maintainer review are still required.

Generation replays checksummed, forward-only SQL against the shadow database
before accepting it. It writes migration SQL plus one committed
`database/generated.ts` artifact containing schema identity, migration
manifest, and registered-query metadata. Opening a database never applies
migrations.

Drops, ambiguous conversions, and destructive constraint changes require an
explicit manual migration; live schema definitions do not retain `.drop()`
markers.

SQLite uses Node's synchronous `node:sqlite` API behind a re-entrant async
connection queue. Transactions and streams hold the connection; cancellation
is checked between streamed rows, but a synchronous statement already running
cannot be interrupted.

## 0.5.0 review

The [API decisions](docs/0.5.0-api.md) record every retained and removed name and
its migration. The [hardening report](docs/0.5.0-hardening.md) distinguishes
regression fixes, executed characterization and the remaining coordinated release gates.
The package version remains 0.4.0 until the coordinated candidate is prepared.
