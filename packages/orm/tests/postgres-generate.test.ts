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
