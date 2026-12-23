# Migration safety

Migration files are forward-only SQL in `database/migrations/`. Their required
headers are:

```sql
-- askr:id 01J...
-- askr:parent 01H...
-- askr:transactional true
-- askr:risk safe
```

The first migration uses parent `none`. Files sort by ULID and form one linear
chain. The generated manifest embeds the complete SQL, id, parent,
transactional flag, risk marker, and SHA-256 checksum.

The target ledger is `_askr_migrations`. Planning rejects:

- edited checksums;
- missing or extra files;
- reordered or forked parents;
- failed or interrupted entries;
- a target/scratch identity collision.

`migration apply` prints the exact pending ids and risk markers, then requires
an interactive answer or `--yes`. It pins a session, obtains the package
advisory lock, and rechecks history. Each normal migration and its successful
ledger write run in one transaction.

A runner that finds the lock taken asks again, at growing intervals of up to
half a second, and holds no snapshot in between, so several instances can apply
at once even while one builds an index concurrently. The wait has no time limit
of its own: `statement_timeout` and `lock_timeout` do not end it, but the
`signal` passed to `apply()` does. The lock belongs to the database session, so
connect directly or through a session pooler, not a transaction pooler. Call
`apply()` without a `plan()` first when instances may start together: while a
non-transactional migration runs, `plan()` and `migration status` report its
`applying` entry as an error.

A file marked `transactional false` is recorded as `applying` before execution.
On an observed error it becomes `failed`; an interruption leaves it
`applying`. Both states block all subsequent plans and applies. After inspecting
the real database, resolve it explicitly:

```text
askr database migration resolve 01J... --database app --applied
askr database migration resolve 01J... --database app --rolled-back
```

Generated diffs fail closed for table/column drops, renames, required-column
additions, enum value removal/reordering, type conversions, and constraint
changes unless the definition carries supported explicit intent. Use
`migration create` for data movement or unsupported PostgreSQL objects.

## SQLite

`generate` and `validate` compare what SQLite reports for the migration history
with what it reports for the definition: tables, columns, declared types,
nullability, defaults, generated columns, keys, unique and check
constraints, foreign keys and their actions, indexes, collations, conflict
clauses, `AUTOINCREMENT`, `WITHOUT ROWID`, `STRICT` and views. Application
property names, codecs and the logical names of types that SQLite stores alike,
such as `uuid` and `text`, make no difference. Triggers are left to migrations.
A clause the definition cannot express, such as `ON DELETE CASCADE` or
`WITHOUT ROWID`, is a difference.

Generated SQLite migrations create tables and views, add columns and rename.
SQLite cannot alter a column or a constraint in place, so write those as a
manual migration that rebuilds the table. Dropping a table that other tables
reference deletes their rows when the foreign key cascades, and foreign keys
cannot be switched off inside a transaction, so the migration must be
non-transactional:

1. Before changing the definition, run
   `askr database migration create --non-transactional`. The command refuses a
   definition that is already ahead of the migrations.
2. Write the statements, following
   [SQLite's procedure](https://www.sqlite.org/lang_altertable.html#otheralter).
3. Change the definition, then run `askr database generate` to check the two
   agree and to refresh `generated.ts`.

For example, to change `users.age` to an integer:

```sql
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE "users_new" ("id" integer NOT NULL PRIMARY KEY, "age" integer);
INSERT INTO "users_new" ("id", "age") SELECT "id", "age" FROM "users";
DROP TABLE "users";
ALTER TABLE "users_new" RENAME TO "users";
COMMIT;
PRAGMA foreign_keys = ON;
```

Recreate the table's indexes and triggers, and run `PRAGMA foreign_key_check`
before relying on the result. If a statement fails, close the application's
connection before anything else: its transaction is still open.

Opening a database never applies migrations. Programmatic `plan()` and
`apply()` use the same manifest, ledger checks, session lock, and transaction
rules as the CLI, but never prompt.

Migration replay uses the driver's complete-script boundary: quoted semicolons
remain SQL text and are never split by an application parser. If a transactional
statement fails, all preceding DDL/data and the applied ledger entry roll back.
A failed rollback quarantines the connection. PostgreSQL discards the poisoned
pool client; SQLite closes the failed adapter and rolls back its remaining writes.
Open a new SQLite adapter before retrying. Non-transactional scripts retain their
explicit partial-state/resolve policy described above.
