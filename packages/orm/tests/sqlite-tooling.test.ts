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

  // A history that uses what a definition has no way to say, with the closest definition.
  it.each([
    [
      "a composite foreign key",
      `CREATE TABLE p (a integer NOT NULL, b integer NOT NULL, PRIMARY KEY (a, b)); CREATE TABLE c (x integer, y integer, FOREIGN KEY (x, y) REFERENCES p (a, b) ON DELETE CASCADE);`,
      `const p = table("p", { a: integer().primaryKey(), b: integer().primaryKey() });
const c = table("c", { x: integer(), y: integer() });`,
      "p, c",
      /table c has COMPOSITE FOREIGN KEY on column x, y:.*p \(a, b\)/,
    ],
    [
      "a second foreign key on a column",
      `CREATE TABLE p (id integer NOT NULL PRIMARY KEY); CREATE TABLE q (id integer NOT NULL PRIMARY KEY); CREATE TABLE c (x integer REFERENCES p (id) REFERENCES q (id));`,
      `const p = table("p", { id: integer().primaryKey() });
const q = table("q", { id: integer().primaryKey() });
const c = table("c", { x: integer().references(() => p.id) });`,
      "p, q, c",
      /table c has SECOND FOREIGN KEY on column x:.*q \(id\)/,
    ],
    [
      "a second foreign key declared the other way round",
      `CREATE TABLE p (id integer NOT NULL PRIMARY KEY); CREATE TABLE q (id integer NOT NULL PRIMARY KEY); CREATE TABLE c (x integer REFERENCES p (id) REFERENCES q (id));`,
      `const p = table("p", { id: integer().primaryKey() });
const q = table("q", { id: integer().primaryKey() });
const c = table("c", { x: integer().references(() => q.id) });`,
      "p, q, c",
      /table c has SECOND FOREIGN KEY on column x:.*p \(id\)/,
    ],
    [
      "a virtual table",
      `CREATE TABLE p (id integer NOT NULL PRIMARY KEY); CREATE VIRTUAL TABLE search USING fts5(body);`,
      `const p = table("p", { id: integer().primaryKey() });`,
      "p",
      /table search has VIRTUAL TABLE:/,
    ],
    [
      "type names no column builder writes",
      `CREATE TABLE p (id INT NOT NULL PRIMARY KEY, a VARCHAR(10), b DATETIME, c FLOAT, d, e DECIMAL(10, 2), f CLOB);`,
      `const p = table("p", { id: integer().primaryKey(), a: text(), b: numeric(), c: real(), d: bytes(), e: numeric(), f: text() });`,
      "p",
      /table p has TYPE VARCHAR\(10\) on column a:/,
    ],
  ])("warns about %s", async (_name, history, declarations, tables, warning) => {
    const target = await project(
      `${declarations}\nexport default defineDatabase({ driver, tables: { ${tables} } });`,
    );
    await target.write(history);
    const result = await target.run("generate");
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toMatch(warning);
    expect(result.output).toMatch(/default: unchanged/);
  });

  const viewProject = async (list: string, declared: string) => {
    const declare = (query: string) => `
const p = table("p", { id: integer().primaryKey(), name: text() });
export default defineDatabase({ driver, tables: { p }, views: [view("v", ${JSON.stringify(query)})] });`;
    const target = await project(declare(declared));
    await target.write(
      `CREATE TABLE p (id integer NOT NULL PRIMARY KEY, name text); CREATE VIEW v (${list}) AS SELECT id, name FROM p;`,
    );
    return { target, declare };
  };

  it("warns about a view's column list that changes nothing, and still compares its query", async () => {
    const { target, declare } = await viewProject("id, name", "SELECT id, name FROM p");
    const result = await target.run("generate");
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(/view v has COLUMN LIST:/);
    await target.define(declare("SELECT id + 1 AS id, name FROM p"));
    expect((await target.run("generate")).code).toBe(1);
  });

  it.each(["name, id", "key, name", "Id, name"])(
    "reports a view's column list (%s) that names its columns differently",
    async (list) => {
      const { target } = await viewProject(list, "SELECT id, name FROM p");
      const result = await target.run("generate");
      expect(result.code, result.output).toBe(1);
      expect(result.output).toMatch(/view v/);
    },
  );

  it("prints a warning once however many clauses earn it", async () => {
    const target = await project(`
const p = table("p", { id: integer().primaryKey(), a: integer(), b: integer() }, { constraints: [unique(["a", "b"]), unique(["b", "a"])] });
export default defineDatabase({ driver, tables: { p } });`);
    await target.write(
      "CREATE TABLE p (id integer NOT NULL PRIMARY KEY, a integer, b integer, UNIQUE (a, b) ON CONFLICT IGNORE, UNIQUE (b, a) ON CONFLICT IGNORE);",
    );
    const result = await target.run("generate");
    expect(result.code, result.output).toBe(0);
    expect(result.output.split("ON CONFLICT IGNORE:"), result.output).toHaveLength(2);
  });

  // Every clause of SQLite's table, index and view grammar that the cases above do not cover.
  it("has no difference left for any other clause SQLite accepts", async () => {
    const target = await project(`
const p = table("Parent", { id: integer().primaryKey(), code: text().notNull().unique() });
const c = table("c", {
  b: integer().primaryKey(), a: integer().primaryKey(),
  plain: text(), named: integer().name("Mixed Case").default("+1"), signed: integer().default("-1"),
  hex: integer().default("0x10"), flag: integer().default("TRUE"), moment: text().default("CURRENT_TIMESTAMP"),
  quoted: text().default('"abc"'), blob: bytes().default("x'00'"), expression: integer().default("abs(-2) + 1"),
  parent: integer().references(() => p.id), code: text().references(() => p.code),
  self: integer(), doubled: integer().generatedAlwaysAs("plain || 'x'"),
}, { constraints: [check("signed < 0"), check("signed < 0"), check("plain IS NOT 'a' COLLATE NOCASE", "named_check"), unique(["plain", "self"]), index(["CASE WHEN plain THEN 1 ELSE 2 END"]), index(["plain COLLATE NOCASE DESC", "lower(plain)"], { where: "plain IS NOT NULL AND self > 0" })] });
export default defineDatabase({ driver, tables: { p, c }, views: [view("v", "WITH q AS (SELECT 1 AS n) SELECT n FROM q UNION SELECT id FROM Parent ORDER BY 1 LIMIT 5")] });`);
    await target.write(`
CREATE TABLE IF NOT EXISTS "Parent" (id integer CONSTRAINT pk PRIMARY KEY ASC NOT NULL, code text NOT NULL CONSTRAINT one UNIQUE);
CREATE TABLE c (
  b integer NOT NULL, a integer NOT NULL, plain text NULL, "Mixed Case" integer DEFAULT +1,
  signed integer DEFAULT -1 CONSTRAINT low CHECK (signed < 0), hex integer DEFAULT 0x10, flag integer DEFAULT TRUE,
  moment text DEFAULT CURRENT_TIMESTAMP, quoted text DEFAULT "abc", blob blob DEFAULT X'00',
  expression integer DEFAULT (abs(-2) + 1), parent integer REFERENCES Parent MATCH FULL NOT DEFERRABLE,
  code text, self integer, doubled integer GENERATED ALWAYS AS (plain || 'x') STORED,
  PRIMARY KEY (b, a), CHECK (signed < 0), CONSTRAINT named_check CHECK (plain IS NOT 'a' COLLATE NOCASE),
  UNIQUE (plain, self), FOREIGN KEY (code) REFERENCES Parent (code) ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS one_i ON c (CASE WHEN plain THEN 1 ELSE 2 END);
CREATE INDEX two_i ON c (plain COLLATE NOCASE DESC, lower(plain) ASC) WHERE plain IS NOT NULL AND self > 0;
CREATE VIEW IF NOT EXISTS v AS WITH q AS (SELECT 1 AS n) SELECT n FROM q UNION SELECT id FROM Parent ORDER BY 1 LIMIT 5;
CREATE TRIGGER g AFTER INSERT ON c BEGIN SELECT 1; END;
ANALYZE;
`);
    const result = await target.run("generate");
    expect(result, result.output).toMatchObject({ code: 0, output: "default: unchanged" });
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

describe("SQLite migration apply from the command line", () => {
  it.runIf(process.getuid?.() !== 0 && process.platform !== "win32")(
    "succeeds in a read-only directory when nothing is pending",
    async () => {
      const target = await sqliteProject();
      try {
        await target.define(`export default defineDatabase({ driver, tables: {} });`);
        await target.write("CREATE TABLE p (id integer NOT NULL PRIMARY KEY);");
        const first = await target.apply();
        expect(first.code, first.output).toBe(0);
        await fs.chmod(target.root, 0o555);
        const again = await target.apply();
        expect(again.code, again.output).toBe(0);
        expect(again.output).toMatch(/0 pending/);
        const huge = await target.run("migration", "apply", `--lock-timeout-ms=${"9".repeat(400)}`);
        expect(huge.output).toMatch(/--lock-timeout-ms requires/);
      } finally {
        await fs.chmod(target.root, 0o755);
        await fs.rm(target.root, { recursive: true, force: true });
      }
    },
  );
});
