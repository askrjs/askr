import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { runDatabaseCli } from "../src/tooling-impl";
import { sqliteProject, type SqliteProject } from "./fixtures/sqlite-project.fixture";

const projects: SqliteProject[] = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((project) => project.remove()));
});

async function project(body: string) {
  const created = await sqliteProject();
  projects.push(created);
  await created.define(body);
  return created;
}

/** A definition generates, applies, validates, and then generates nothing more. */
async function roundTrip(target: SqliteProject) {
  const first = await target.run("generate");
  expect(first.code, first.output).toBe(0);
  const applied = await target.apply();
  expect(applied.code, applied.output).toBe(0);
  const files = await target.files();
  const validated = await target.run("validate");
  expect(validated.code, validated.output).toBe(0);
  const second = await target.run("generate");
  expect(second, second.output).toMatchObject({ code: 0, output: "default: unchanged" });
  expect(await target.files()).toEqual(files);
}

describe("SQLite generate and validate", { timeout: 30_000 }, () => {
  it("handles a schema with a view", async () => {
    const target = await project(`
const items = table("items", { id: integer().primaryKey(), label: text() });
export default defineDatabase({ driver, tables: { items }, views: [view("labels", "SELECT label FROM items")] });
`);
    await roundTrip(target);
    expect(target.query("SELECT * FROM labels")).toEqual([]);
  });

  it.each([
    [
      "uuid keys, booleans and camelCase names",
      `const users = table("users", { id: uuid().primaryKey(), isActive: boolean().notNull().default("true"), createdAt: timestamp().defaultNow(), loginCount: bigInt(), score: doublePrecision(), payload: json(), born: date(), blob: bytes(), price: numeric(10, 2) });`,
      "users",
    ],
    [
      "check constraints",
      `const users = table("users", { id: integer().primaryKey(), age: integer() }, { constraints: [check("age >= 0", "age_positive"), check("\\"age\\" < 200 OR age IS NULL")] });`,
      "users",
    ],
    [
      "foreign keys, including forward and self references",
      `const posts = table("posts", { id: integer().primaryKey(), authorId: uuid().notNull().references(() => users.id), parentId: integer().references((): orm.AnyColumn => posts.id) });
const users = table("users", { id: uuid().primaryKey() });`,
      "posts, users",
    ],
    [
      "unique constraints and partial, unique and expression indexes",
      `const users = table("users", { id: integer().primaryKey(), email: text().notNull().unique(), tenant: integer(), name: text() }, { constraints: [unique(["tenant", "name"], "tenant_name"), index(["lower(name)"]), index(["tenant DESC", "name ASC"], { unique: true, where: "name IS NOT NULL", name: "named" })] });`,
      "users",
    ],
    [
      "literal, expression and NULL defaults",
      `const values = table("values", { id: integer().primaryKey(), a: text().default("'it''s'"), b: integer().default("-1"), c: text().default("lower('A')"), d: text().default("NULL"), e: integer().default("(1 + 2) * 3"), f: text().default("''") });`,
      "values",
    ],
    [
      "generated columns and composite keys",
      `const lines = table("lines", { orderId: integer().primaryKey(), line: integer().primaryKey(), quantity: integer().notNull(), doubled: integer().generatedAlwaysAs("quantity * 2") });`,
      "lines",
    ],
    [
      "names that need quotes",
      `const items = table("order", { select: integer().name("select").primaryKey(), spaced: text().name("has space").unique(), quoted: text().name('say "hi"') }, { constraints: [check("length([has space]) > 0")] });
const other = table("has space", { id: integer().primaryKey(), ref: integer().references(() => items.select) });`,
      "items, other",
    ],
  ])("round-trips %s", async (_name, declarations, tables) => {
    const target = await project(
      `${declarations}\nexport default defineDatabase({ driver, tables: { ${tables} } });`,
    );
    await roundTrip(target);
  });

  it("round-trips views that build on each other, with quoted names and columns", async () => {
    const target = await project(`
const items = table("items", { id: integer().primaryKey(), label: text() });
export default defineDatabase({ driver, tables: { items }, views: [
  view("a top", 'SELECT "Label" FROM "z base"'),
  view("z base", 'SELECT label AS "Label" FROM items -- every item\\n;'),
] });
`);
    await roundTrip(target);
  });

  it("accepts hand-written migrations that say the same differently", async () => {
    const target = await project(`
const users = table("users", { id: uuid().primaryKey(), email: text().notNull().unique(), isAdmin: boolean().notNull().default("false"), team: integer().references(() => teams.id) }, { constraints: [check("length(email) > 0"), index(["team"])] });
const teams = table("teams", { id: integer().primaryKey() });
export default defineDatabase({ driver, tables: { users, teams }, views: [view("emails", "SELECT email FROM users")] });
`);
    await target.write(`
/* logical type names, as earlier releases required */
create table teams (id INTEGER primary key);
CREATE TABLE [users] (
  id uuid PRIMARY KEY,
  "email" TEXT NOT NULL CHECK ((LENGTH("email") > 0)),
  is_admin boolean NOT NULL DEFAULT (false),
  team INTEGER REFERENCES Teams,
  UNIQUE ("email")
);
CREATE INDEX whatever ON users ("team" ASC);
CREATE VIEW emails AS select "email" from users;
CREATE TRIGGER kept AFTER DELETE ON users BEGIN SELECT 1; END;
`);
    const validated = await target.run("generate");
    expect(validated, validated.output).toMatchObject({ code: 0, output: "default: unchanged" });
  });

  const BASE = `
const teams = table("teams", { id: integer().primaryKey() });
const users = table("users", { id: integer().primaryKey(), email: text().notNull(), age: integer().default("1"), team: integer().references(() => teams.id) }, { constraints: [check("age > 0"), index(["age"], { name: "by_age", where: "age > 1" })] });
export default defineDatabase({ driver, tables: { teams, users }, views: [view("emails", "SELECT email FROM users")] });
`;
  const SQL = {
    teams: `CREATE TABLE teams (id integer NOT NULL PRIMARY KEY);`,
    users: `CREATE TABLE users (id integer NOT NULL PRIMARY KEY, email text NOT NULL, age integer DEFAULT 1, team integer REFERENCES teams (id), CHECK (age > 0));`,
    rest: `CREATE INDEX by_age ON users (age) WHERE age > 1; CREATE VIEW emails AS SELECT email FROM users;`,
  };

  it.each<[string, keyof typeof SQL, string, string]>([
    ["a column type", "users", "email text", "email blob"],
    ["nullability", "users", "email text NOT NULL", "email text"],
    ["a default", "users", "DEFAULT 1", "DEFAULT 2"],
    ["a removed default", "users", " DEFAULT 1", ""],
    ["a default's string case", "users", "DEFAULT 1", "DEFAULT 'A'"],
    ["a check", "users", "age > 0", "age >= 0"],
    ["a removed check", "users", ", CHECK (age > 0)", ""],
    ["an extra unique constraint", "users", "CHECK (age > 0)", "CHECK (age > 0), UNIQUE (email)"],
    ["a removed foreign key", "users", " REFERENCES teams (id)", ""],
    ["a generated column", "users", "age integer DEFAULT 1", "age integer AS (id) STORED"],
    ["an index predicate", "rest", "WHERE age > 1", "WHERE age > 2"],
    ["a unique index", "rest", "CREATE INDEX", "CREATE UNIQUE INDEX"],
    ["an index's columns", "rest", "(age) WHERE", "(age DESC) WHERE"],
    ["an index's name", "rest", "by_age", "other_name"],
    ["a view", "rest", "SELECT email FROM users", "SELECT id FROM users"],
    ["a view column name", "rest", "SELECT email FROM users", 'SELECT email AS "Email" FROM users'],
    [
      "an extra virtual table",
      "rest",
      "FROM users;",
      "FROM users; CREATE VIRTUAL TABLE s USING fts5(a);",
    ],
    ["an extra table", "rest", "FROM users;", "FROM users; CREATE TABLE extra (id integer);"],
  ])("detects a change in %s", async (_name, part, before, after) => {
    const target = await project(BASE);
    expect(SQL[part]).toContain(before);
    await target.write(
      Object.values({ ...SQL, [part]: SQL[part].replace(before, after) }).join("\n"),
    );
    const validated = await target.run("validate");
    expect(validated.code, validated.output).toBe(1);
    expect(validated.output).toMatch(/does not produce/);
    const generated = await target.run("generate");
    expect(generated.code, generated.output).toBe(1);
    expect(await target.files()).toHaveLength(1);
  });

  it.each<[string, keyof typeof SQL, string, string, string]>([
    ["ON DELETE CASCADE", "users", "teams (id)", "teams (id) ON DELETE CASCADE", "team"],
    ["ON DELETE SET NULL", "users", "teams (id)", "teams (id) ON DELETE SET NULL", "team"],
    ["ON DELETE SET DEFAULT", "users", "teams (id)", "teams (id) ON DELETE SET DEFAULT", "team"],
    ["ON DELETE RESTRICT", "users", "teams (id)", "teams (id) ON DELETE RESTRICT", "team"],
    ["ON UPDATE CASCADE", "users", "teams (id)", "teams (id) ON UPDATE CASCADE", "team"],
    ["ON UPDATE SET NULL", "users", "teams (id)", "teams (id) ON UPDATE SET NULL", "team"],
    [
      "DEFERRABLE INITIALLY DEFERRED",
      "users",
      "teams (id)",
      "teams (id) DEFERRABLE INITIALLY DEFERRED",
      "team",
    ],
    ["COLLATE NOCASE", "users", "email text", "email text COLLATE NOCASE", "email"],
    [
      "ON CONFLICT IGNORE",
      "users",
      "email text NOT NULL",
      "email text NOT NULL ON CONFLICT IGNORE",
      "email",
    ],
    ["AUTOINCREMENT", "users", "PRIMARY KEY, email", "PRIMARY KEY AUTOINCREMENT, email", "id"],
    ["WITHOUT ROWID", "users", "CHECK (age > 0))", "CHECK (age > 0)) WITHOUT ROWID", ""],
    ["STRICT", "users", "CHECK (age > 0))", "CHECK (age > 0)) STRICT", ""],
    ["DESC PRIMARY KEY", "users", "PRIMARY KEY, email", "PRIMARY KEY DESC, email", ""],
  ])("warns about %s and carries on", async (feature, part, before, after, column) => {
    const target = await project(BASE);
    expect(SQL[part]).toContain(before);
    await target.write(
      Object.values({ ...SQL, [part]: SQL[part].replace(before, after) }).join("\n"),
    );
    const warning = `warning: table users has ${feature}${column && ` on column ${column}`}:`;
    for (const args of [["generate"], ["validate"], ["migration", "create"]]) {
      const result = await target.run(...args);
      expect(result.code, result.output).toBe(0);
      expect(result.output.split(warning), result.output).toHaveLength(2);
    }
  });

  it("lets a history with an undeclared collation create, generate, apply and validate", async () => {
    const declare = (extra: string) =>
      `const items = table("items", { id: integer().primaryKey(), name: text()${extra} });\nexport default defineDatabase({ driver, tables: { items } });`;
    const target = await project(declare(""));
    await target.write(
      "CREATE TABLE items (id integer NOT NULL PRIMARY KEY, name text COLLATE NOCASE);",
    );
    const warning = {
      table: "items",
      column: "name",
      feature: "COLLATE NOCASE",
      meaning: expect.any(String),
    };
    const created = await target.run("migration", "create", "--json");
    expect(created.code, created.output).toBe(0);
    expect(JSON.parse(created.output).results[0].warnings).toEqual([warning]);
    await target.define(declare(", more: integer()"));
    expect((await target.run("generate")).output).toMatch(/default: generated/);
    expect((await target.apply()).code).toBe(0);

    const received: unknown[] = [];
    const io = { log: () => undefined, error: () => undefined };
    const code = await runDatabaseCli(["validate"], {
      cwd: target.root,
      io,
      onWarning: (entry) => received.push(entry),
    });
    expect(code).toBe(0);
    expect(received).toEqual([{ database: "default", ...warning }]);
  });

  it.each([
    [
      "a virtual generated column",
      'integer().generatedAlwaysAs("id")',
      "b integer AS (id) VIRTUAL",
      /has VIRTUAL GENERATED on column b:/,
    ],
    [
      "a collated unique constraint",
      "integer().unique()",
      "b integer, UNIQUE (b COLLATE NOCASE)",
      /has COLLATE NOCASE IN UNIQUE on column b:/,
    ],
    [
      "a descending unique constraint",
      "integer().unique()",
      "b integer, UNIQUE (b DESC)",
      /has DESC IN UNIQUE on column b:/,
    ],
  ])("warns about %s", async (_name, declared, column, warning) => {
    const target = await project(`
const items = table("items", { id: integer().primaryKey(), b: ${declared} });
export default defineDatabase({ driver, tables: { items } });
`);
    await target.write(`CREATE TABLE items (id integer NOT NULL PRIMARY KEY, ${column});`);
    const result = await target.run("generate");
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(warning);
    expect(await target.files()).toHaveLength(1);
  });

  it.each([
    ["an index collation", "CREATE INDEX i ON items (name COLLATE NOCASE)"],
    ["an index direction", "CREATE INDEX i ON items (name DESC)"],
  ])("rejects a mismatch in %s, which a definition can declare", async (_name, sql) => {
    const target = await project(`
const items = table("items", { id: integer().primaryKey(), name: text() }, { constraints: [index(["name"], { name: "i" })] });
export default defineDatabase({ driver, tables: { items } });
`);
    await target.write(`CREATE TABLE items (id integer NOT NULL PRIMARY KEY, name text); ${sql};`);
    const result = await target.run("validate");
    expect(result.code, result.output).toBe(1);
  });

  it("is unchanged by the hand-written schema the changes above start from", async () => {
    const target = await project(BASE);
    await target.write(Object.values(SQL).join("\n"));
    const generated = await target.run("generate");
    expect(generated, generated.output).toMatchObject({ code: 0, output: "default: unchanged" });
  });

  it("names what differs", async () => {
    const target = await project(BASE);
    await target.write(Object.values(SQL).join("\n").replace("DEFAULT 1", "DEFAULT 2"));
    expect((await target.run("validate")).output).toMatch(
      /column users\.age default is "2" in the migrations and "1" in the definition/,
    );
  });

  it.each([
    ["a column with a unique constraint", `more: text().unique()`],
    ["a stored generated column", `more: text().generatedAlwaysAs("'x'")`],
    ["a column defaulting to the current time", `more: timestamp().defaultNow()`],
    ["a column with an expression default", `more: text().default("lower('A')")`],
  ])("refuses to add %s, which needs a rebuild", async (_name, column) => {
    const declare = (extra: string) =>
      `const users = table("users", { id: integer().primaryKey()${extra} });\nexport default defineDatabase({ driver, tables: { users } });`;
    const target = await project(declare(""));
    await roundTrip(target);
    target.execute("INSERT INTO users VALUES (1)");
    await target.define(declare(`, ${column}`));
    const generated = await target.run("generate");
    expect(generated.code, generated.output).toBe(1);
    expect(generated.output).toMatch(/manual migration/);
    expect(await target.files()).toHaveLength(1);
  });

  it("adds columns, tables and views, and renames, keeping rows", async () => {
    const target = await project(`
const users = table("users", { id: integer().primaryKey(), email: text().notNull() });
export default defineDatabase({ driver, tables: { users } });
`);
    await roundTrip(target);
    target.execute("INSERT INTO users (id, email) VALUES (1, 'a@b')");
    await target.define(`
const teams = table("teams", { id: uuid().primaryKey(), isOpen: boolean().default("true") });
const users = table("accounts", { id: integer().primaryKey(), mailAddress: text().notNull().renamedFrom("email"), teamId: uuid().references(() => teams.id), isActive: boolean().notNull().default("true") }, { renamedFrom: "users" });
export default defineDatabase({ driver, tables: { users, teams }, views: [view("open teams", "SELECT id FROM teams WHERE is_open")] });
`);
    await roundTrip(target);
    expect(target.query("SELECT * FROM accounts")).toEqual([
      { id: 1, mail_address: "a@b", team_id: null, is_active: 1 },
    ]);
  });

  const REBUILD = (age: string) => `
const teams = table("teams", { id: integer().primaryKey() });
const users = table("users", { id: integer().primaryKey(), age: ${age}, teamId: integer().references(() => teams.id) }, { constraints: [index(["team_id"], { name: "users_by_team" })] });
const posts = table("posts", { id: integer().primaryKey(), userId: integer().notNull().references(() => users.id) });
export default defineDatabase({ driver, tables: { teams, users, posts }, views: [view("ages", 'SELECT "age" FROM "users"')] });
`;
  const TRIGGER = `CREATE TRIGGER "users_age" BEFORE INSERT ON "users" WHEN NEW."age" < 0
BEGIN SELECT RAISE(ABORT, 'age must not be negative'); END;`;

  async function beforeRebuild() {
    const target = await project(REBUILD("text()"));
    await roundTrip(target);
    await target.write(TRIGGER);
    expect((await target.run("generate")).code).toBe(0);
    expect((await target.apply()).code).toBe(0);
    target.execute(
      "INSERT INTO teams (id) VALUES (3); INSERT INTO users (id, age, team_id) VALUES (1, '41', 3); INSERT INTO posts (id, user_id) VALUES (7, 1)",
    );
    const created = await target.run("migration", "create", "--non-transactional");
    expect(created.code, created.output).toBe(0);
    const draft = path.join(target.migrations, (await target.files()).at(-1)!);
    const header = (await target.last()).split("\n\n")[0]!;
    const guide = await fs.readFile(
      path.resolve(import.meta.dirname, "../docs/migrations.md"),
      "utf8",
    );
    const recipe = /```sql\n(PRAGMA foreign_keys = OFF;[\s\S]*?)```/.exec(guide)![1]!;
    return { target, draft, header, recipe };
  }

  it("keeps rows, keys, the index, trigger and view through the documented rebuild", async () => {
    const { target, draft, header, recipe } = await beforeRebuild();
    await fs.writeFile(draft, `${header}\n\n${recipe}`);
    await target.define(REBUILD("integer()"));
    const refreshed = await target.run("generate");
    expect(refreshed, refreshed.output).toMatchObject({ code: 0, output: "default: unchanged" });
    const applied = await target.apply();
    expect(applied.code, applied.output).toBe(0);

    expect(target.query("SELECT id, age, team_id FROM users")).toEqual([
      { id: 1, age: 41, team_id: 3 },
    ]);
    expect(target.query("SELECT * FROM posts")).toEqual([{ id: 7, user_id: 1 }]);
    expect(target.query("SELECT * FROM ages")).toEqual([{ age: 41 }]);
    expect(target.query("PRAGMA foreign_key_check")).toEqual([]);
    expect(() => target.execute("INSERT INTO posts (id, user_id) VALUES (8, 99)")).toThrow(
      /FOREIGN KEY/,
    );
    expect(() => target.execute("INSERT INTO users (id, team_id) VALUES (2, 99)")).toThrow(
      /FOREIGN KEY/,
    );
    expect(() => target.execute("INSERT INTO users (id, age) VALUES (2, -1)")).toThrow(/negative/);
    expect(
      target.query("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'users'"),
    ).toEqual([{ name: "users_by_team" }]);
    const generated = await target.run("generate");
    expect(generated, generated.output).toMatchObject({ code: 0, output: "default: unchanged" });
  });

  it("records a rebuild that fails as failed, with the schema and rows as they were", async () => {
    const { target, draft, header, recipe } = await beforeRebuild();
    await fs.writeFile(draft, `${header}\n\n${recipe}`);
    await target.define(REBUILD("integer()"));
    expect((await target.run("generate")).code).toBe(0);
    // Something in the live database that the recipe did not expect.
    target.execute('CREATE TABLE "users_new" (x)');
    expect((await target.apply()).code).toBe(1);
    expect(target.query("SELECT state FROM _askr_migrations ORDER BY id DESC LIMIT 1")).toEqual([
      { state: "failed" },
    ]);
    expect(target.query("SELECT * FROM ages")).toEqual([{ age: "41" }]);
    expect(target.query("SELECT * FROM posts")).toEqual([{ id: 7, user_id: 1 }]);
  });

  it("creates no migration for an empty definition", async () => {
    const target = await project(`export default defineDatabase({ driver, tables: {} });`);
    expect(await target.run("generate")).toMatchObject({ code: 0, output: "default: unchanged" });
    expect(await target.files()).toEqual([]);
  });
});
