import { Client } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { diffSnapshots } from "../src/tooling-impl";
import { postgresUrl, scratchDatabases } from "./fixtures/postgres-scratch.fixture";
import { sqliteProject, type SqliteProject } from "./fixtures/sqlite-project.fixture";

const databases = scratchDatabases("generate");
const projects: SqliteProject[] = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((project) => project.remove()));
});
afterAll(async () => {
  if (postgresUrl) await databases.drop();
});

async function project(dialect: "postgres" | "sqlite") {
  const created = await sqliteProject(
    dialect === "postgres" ? { url: databases.url, shadowUrl: databases.shadowUrl } : undefined,
  );
  projects.push(created);
  /** Defines the schema, then generates, applies and validates it. */
  const migrate = async (body: string) => {
    await created.define(body);
    for (const run of [
      () => created.run("generate"),
      () => created.apply(),
      () => created.run("validate"),
    ]) {
      const result = await run();
      expect(result.code, result.output).toBe(0);
    }
  };
  return Object.assign(created, { migrate });
}

const dialects = ["sqlite", ...(postgresUrl ? (["postgres"] as const) : [])] as const;

describe.each(dialects)("generate on %s", { timeout: 60_000 }, (dialect) => {
  beforeEach(async () => {
    if (dialect === "postgres") await databases.reset();
  });

  it("creates a view after the views it selects from", async () => {
    const target = await project(dialect);
    const define = (views: string) => `
const items = table("items", { id: integer().primaryKey() });
export default defineDatabase({ driver, tables: { items }, views: [${views}] });
`;
    const initial = `view("a_top", "SELECT id FROM b_base"), view("b_base", "SELECT id FROM items")`;
    await target.migrate(define(initial));
    await target.migrate(
      define(
        `${initial}, view("c_new", "SELECT id FROM d_new"), view("d_new", "SELECT id FROM a_top")`,
      ),
    );
  });
});

(postgresUrl ? describe : describe.skip)("generate column changes", { timeout: 60_000 }, () => {
  beforeEach(() => databases.reset());

  const schema = (tables: string, names: string) =>
    `${tables}\nexport default defineDatabase({ driver, tables: { ${names} } });\n`;

  it("changes, drops and adds column defaults", async () => {
    const target = await project("postgres");
    await target.migrate(
      schema(
        `const items = table("items", { a: integer().default("0"), b: text().default("'x'"), c: integer(), d: integer().default("1") });`,
        "items",
      ),
    );
    await target.migrate(
      schema(
        `const items = table("items", { a: integer().default("1"), b: text(), c: integer().default("2"), e: integer().default("3").renamedFrom("d") });`,
        "items",
      ),
    );
    const sql = await target.last();
    expect(sql).toContain('ALTER COLUMN "a" SET DEFAULT 1');
    expect(sql).toContain('ALTER COLUMN "b" DROP DEFAULT');
    expect(sql).toContain('ALTER COLUMN "c" SET DEFAULT 2');
    expect(sql).toContain('ALTER COLUMN "e" SET DEFAULT 3');
  });

  it("changes a default together with its column's type", async () => {
    const target = await project("postgres");
    await target.migrate(
      schema(`const items = table("items", { a: text().default("'1'") });`, "items"),
    );
    await target.migrate(
      schema(
        `const items = table("items", { a: integer().default("2").convertUsing("a::integer") });`,
        "items",
      ),
    );
  });

  it("adds a foreign key to an existing column", async () => {
    const target = await project("postgres");
    const users = `const users = table("users", { id: integer().primaryKey() });`;
    await target.migrate(
      schema(`${users}\nconst posts = table("posts", { author: integer() });`, "users, posts"),
    );
    await target.migrate(
      schema(
        `${users}\nconst posts = table("posts", { author: integer().references(() => users.id) });`,
        "users, posts",
      ),
    );
    expect(await target.last()).toContain('ADD FOREIGN KEY ("author")');

    // The foreign key follows a renamed table and column, so nothing about it changes.
    await target.migrate(
      schema(
        `const people = table("people", { key: integer().primaryKey().renamedFrom("id") }, { renamedFrom: "users" });
const posts = table("posts", { author: integer().references(() => people.key) });`,
        "people, posts",
      ),
    );
    expect(await target.last()).not.toContain("FOREIGN KEY");
  });

  it("applies nothing while existing rows violate a generated foreign key", async () => {
    const target = await project("postgres");
    const users = `const users = table("users", { id: integer().primaryKey() });`;
    await target.migrate(
      schema(`${users}\nconst posts = table("posts", { author: integer() });`, "users, posts"),
    );
    const client = new Client({ connectionString: databases.url });
    await client.connect();
    try {
      await client.query("INSERT INTO posts VALUES (7)");
      await target.define(
        schema(
          `${users}\nconst posts = table("posts", { author: integer().references(() => users.id) });`,
          "users, posts",
        ),
      );
      expect((await target.run("generate")).code).toBe(0);
      const failed = await target.apply();
      expect(failed.code, failed.output).toBe(1);
      expect(failed.output).toMatch(/violates foreign key constraint/);
      const count = "SELECT count(*)::integer AS n FROM";
      await expect(client.query(`${count} _askr_migrations`)).resolves.toMatchObject({
        rows: [{ n: 1 }],
      });
      await expect(client.query(`${count} posts`)).resolves.toMatchObject({ rows: [{ n: 1 }] });
      await client.query("INSERT INTO users VALUES (7)");
      const retried = await target.apply();
      expect(retried.code, retried.output).toBe(0);
    } finally {
      await client.end();
    }
  });

  it.each([
    [
      "a removed foreign key",
      `const posts = table("posts", { author: integer() });`,
      /foreign key on posts\.author/,
    ],
    [
      "a check added with a rename",
      `const posts = table("posts", { writer: integer().references(() => users.id).renamedFrom("author") }, { constraints: [check("writer > 0")] });`,
      /posts.*writer > 0/,
    ],
  ])("names what it cannot generate: %s", async (_name, posts, message) => {
    const target = await project("postgres");
    const users = `const users = table("users", { id: integer().primaryKey() });`;
    await target.migrate(
      schema(
        `${users}\nconst posts = table("posts", { author: integer().references(() => users.id) });`,
        "users, posts",
      ),
    );
    const files = await target.files();
    await target.define(schema(`${users}\n${posts}`, "users, posts"));
    const result = await target.run("generate");
    expect(result.code, result.output).toBe(1);
    expect(result.output).toMatch(message);
    expect(await target.files()).toEqual(files);
  });
});

describe("view order", () => {
  const view = (name: string, query: string) => ({
    kind: "view" as const,
    schema: "public",
    name,
    query,
  });
  const order = (...views: ReturnType<typeof view>[]) =>
    [
      ...diffSnapshots(
        { version: 1, tables: [], enums: [], views: [] },
        { version: 1, tables: [], enums: [], views },
      ).matchAll(/CREATE VIEW "public"\."(\w+)"/g),
    ].map((match) => match[1]);

  it.each([
    ["a column", "SELECT t.id, t.z_report FROM t"],
    ["a selected column", "SELECT id, z_report FROM t WHERE z_report > 0 ORDER BY id, z_report"],
    ["a function and its argument", "SELECT coalesce(z_report, 0), z_report(id) FROM t"],
  ])("is not led astray by %s with the name of a view", (_name, query) => {
    expect(
      order(view("a_orders", query), view("z_report", "SELECT a_orders.id FROM a_orders")),
    ).toEqual(["a_orders", "z_report"]);
  });

  it.each([
    "SELECT EXTRACT(year FROM a_top) AS y FROM t",
    "SELECT SUBSTRING(t.a FROM a_top) AS y FROM t",
    "SELECT TRIM(BOTH FROM a_top) AS y FROM t",
    "SELECT OVERLAY(t.a PLACING 'x' FROM a_top) AS y FROM t",
    "SELECT id FROM t WHERE a IS NOT DISTINCT FROM a_top",
  ])("does not take the FROM in %s to name a relation", (query) => {
    // A false reading would make the two views seem to read each other.
    expect(order(view("a_top", "SELECT y FROM z_base"), view("z_base", query))).toEqual([
      "z_base",
      "a_top",
    ]);
  });

  it.each([
    "SELECT id FROM z_report",
    "SELECT id FROM public.z_report r",
    'SELECT id FROM "z_report"',
    "SELECT t.id FROM t, z_report",
    "SELECT t.id FROM t AS a, z_report AS b",
    "SELECT t.id FROM (t JOIN z_report r ON ((r.id = t.id)))",
    "SELECT t.id FROM t LEFT JOIN z_report USING (id)",
    "SELECT id FROM t WHERE (id IN ( SELECT z_report.id FROM z_report))",
    "SELECT ( SELECT max(id) AS max FROM z_report) AS latest",
    "SELECT q.id FROM ( SELECT id FROM t) q, z_report",
    "SELECT id FROM t WHERE id IN z_report",
    "SELECT id FROM t UNION SELECT id FROM z_report",
    "SELECT id FROM `z_report`",
    "SELECT id FROM [z_report]",
    "SELECT EXTRACT(year FROM (SELECT max(id) FROM z_report)) AS y",
  ])("creates the view that %s reads first", (query) => {
    expect(order(view("a_orders", query), view("z_report", "SELECT 1 AS id"))).toEqual([
      "z_report",
      "a_orders",
    ]);
  });

  it("keeps the order of views that seem to read each other", () => {
    expect(
      order(
        view("a", "SELECT id FROM b"),
        view("b", "SELECT id FROM a"),
        view("c", "SELECT id FROM a"),
      ),
    ).toEqual(["a", "b", "c"]);
  });
});
