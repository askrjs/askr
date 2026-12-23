import { afterAll, afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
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
