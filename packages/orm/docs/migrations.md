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
transactional flag, risk marker, and SHA-256 checksum. The checksum ignores line
endings (CRLF and LF).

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
changes unless the definition carries supported explicit intent. PostgreSQL
diffs do set and drop column defaults and add a foreign key to an existing column;
changing or removing a foreign key is manual. Use
`migration create` for data movement or unsupported PostgreSQL objects.

## Concurrent runners

Any number of runners may apply at once. One holds the migration lock and reads
the ledger while it holds it; the others wait, then find nothing left to do. A
recorded migration is then never run or overwritten again, provided that every
runner takes the lock: PostgreSQL runners connect without a transaction or
statement pooler, and every SQLite runner is newer than 0.7.0, uses a local file
system, opens the database under one name rather than through hard links, can
write the lock file, and nobody removes that file while a runner works. What
happens when a runner is killed depends on the migration: a transactional one is
rolled back and the next runner applies it, and a non-transactional one is left
`applying` until you `resolve` it.

A waiting runner calls `onEvent` with `lock-waiting` at once and every five
seconds after, with the `holder` where the database can tell, and the CLI prints
the same. The wait has no limit unless you set `lockTimeoutMs`, or pass
`--lock-timeout-ms` to the CLI. The `signal` passed to `apply()`, or Ctrl+C in
the CLI, also ends it.

Call `apply()` without a `plan()` first when instances may start together: while
a non-transactional migration runs, `plan()` and `migration status` report its
`applying` entry as an error.

`plan()` and `migration status` write nothing: a database without the ledger
table has no applied migrations. `apply()` creates the table under the lock.
A table of that name that lacks a ledger column, or whose `id` is not unique, is
refused and left as it is.

On PostgreSQL, `apply()` keeps its ledger in the schema that is current when it
starts, even if a migration sets `search_path`. The new `search_path` still
applies to the later migrations of that run.

**PostgreSQL.** `apply()` closes its connection when it is done, so what a
migration changes with `SET` does not reach later queries. Inside your own
`session()` it uses that session's connection and leaves it open, with the
changed settings.

**PostgreSQL.** The lock is a session advisory lock. A waiting runner asks for it
at intervals of up to half a second and holds no snapshot in between, so another
runner can build an index concurrently. `statement_timeout` and `lock_timeout` do
not end this wait. The lock needs one server session from start to finish:
connect directly or through a session pooler. A transaction or statement pooler
can send the unlock to another session, which leaves the lock held until the
first one is closed, so they are not supported for migrations.

**SQLite.** The lock is an exclusive lock on `<database>.migration-lock`, an
empty file created beside the database and left there. It may be ignored in git,
for example with `*.migration-lock`; do not delete it while a runner is working.
The operating system releases the lock when its process ends. The lock relies on
file locking, so it does not protect a database on a network file system, and two
hard links to one database have two locks. A lock file that cannot be written,
such as one left by another user, is refused, because SQLite would lock nothing.
`apply()` with nothing pending reads the ledger and takes no lock, so it works in
a read-only directory, except for a database in WAL mode, where SQLite has to
write even to read (`attempt to write a readonly database`). Each transactional migration takes SQLite's write lock as
it begins, and a migration waits up to five seconds for an application write to
finish. A runner from 0.7.0 or earlier does not take the lock, so do not run one
alongside a newer one. A database in memory needs no lock and has no file.

## SQLite

`generate` and `validate` compare what SQLite reports for the migration history
with what it reports for the definition: tables, columns, declared types,
nullability, defaults, generated columns, keys, unique and check
constraints, foreign keys and their actions, indexes, collations, conflict
clauses, `AUTOINCREMENT`, `WITHOUT ROWID`, `STRICT` and views. Application
property names, codecs and the logical names of types that SQLite stores alike,
such as `uuid` and `text`, make no difference. Triggers are left to migrations.

A definition cannot declare `COLLATE` on a column or unique constraint, `STRICT`,
`WITHOUT ROWID`, `AUTOINCREMENT`, a `DESC` primary key or unique constraint,
foreign key actions, deferred foreign keys, composite foreign keys, a second
foreign key on one column, conflict clauses, virtual generated columns, virtual
tables, a view's column list, or a type name no column builder writes, such as
`VARCHAR(10)`, which is compared by its SQLite affinity. These are not
differences. Each command that compares the
schema warns about them once, naming the table: a table rebuild has to repeat
them. With `--json` the warnings are in each result, and `runDatabaseCli` passes
them to `onWarning`. A collation or direction in an index is part of the index
definition, so it is compared.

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

A rebuild drops the table, and with it its indexes and triggers, and SQLite
refuses to rename a table into place while a view still names it. So drop every
view that uses the table, directly or through another view, and create the
indexes, triggers and views again. For example, to change `users.age` to an
integer, where `users` references `teams`, `posts` references `users`, and it
has an index, a trigger and a view:

```sql
PRAGMA foreign_keys = OFF;
BEGIN;
DROP VIEW "ages";
CREATE TABLE "users_new" (
  "id" integer NOT NULL PRIMARY KEY,
  "age" integer,
  "team_id" integer REFERENCES "teams" ("id")
);
INSERT INTO "users_new" ("id", "age", "team_id") SELECT "id", "age", "team_id" FROM "users";
DROP TABLE "users";
ALTER TABLE "users_new" RENAME TO "users";
CREATE INDEX "users_by_team" ON "users" ("team_id");
CREATE TRIGGER "users_age" BEFORE INSERT ON "users" WHEN NEW."age" < 0
BEGIN SELECT RAISE(ABORT, 'age must not be negative'); END;
CREATE VIEW "ages" AS SELECT "age" FROM "users";
COMMIT;
PRAGMA foreign_keys = ON;
```

Triggers on other tables that name the rebuilt one have to be dropped and created
again too. Run `PRAGMA foreign_key_check` before relying on the result. If a
statement fails, the runner rolls the open transaction back, turns foreign keys
on again and records the migration as `failed`.

Opening a database never applies migrations. Programmatic `plan()` and
`apply()` use the same manifest, ledger checks, session lock, and transaction
rules as the CLI, but never prompt.

Migration replay uses the driver's complete-script boundary: the script is sent
whole. The one exception is a non-transactional PostgreSQL migration that
PostgreSQL refuses because a statement, such as `CREATE INDEX CONCURRENTLY`,
cannot run inside the transaction it makes of a whole script. Its statements are
then sent one at a time, so those before a failing one stay applied. A script
with its own `BEGIN` or `COMMIT` is never sent again. If a transactional
statement fails, all preceding DDL/data and the applied ledger entry roll back.
A failed rollback quarantines the connection. PostgreSQL discards the poisoned
pool client; SQLite closes the failed adapter and rolls back its remaining writes.
Open a new SQLite adapter before retrying. Non-transactional scripts retain their
explicit partial-state/resolve policy described above.
