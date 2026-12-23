import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runDatabaseCli } from "../../src/tooling-impl";

/**
 * A throwaway database project driven through the public CLI. It uses SQLite unless the URLs of
 * a PostgreSQL target and shadow database are given.
 */
export async function sqliteProject(server?: { readonly url: string; readonly shadowUrl: string }) {
  const root = await fs.mkdtemp(
    path.join(path.resolve(import.meta.dirname, "../.."), ".orm-sqlite-project-"),
  );
  const directory = path.join(root, "database");
  const migrations = path.join(directory, "migrations");
  const file = path.join(root, "target.sqlite");
  await fs.mkdir(migrations, { recursive: true });
  const messages: string[] = [];
  const io = {
    log: (value: unknown = "") => messages.push(String(value)),
    error: (value: unknown = "") => messages.push(String(value)),
  };
  const run = async (...args: string[]) => {
    messages.length = 0;
    const code = await runDatabaseCli(args, { cwd: root, io });
    return { code, output: messages.join("\n") };
  };
  return {
    root,
    file,
    migrations,
    run,
    /** `body` is the source of the database module: declarations, then `export default`. */
    async define(body: string) {
      await fs.writeFile(
        path.join(directory, "index.ts"),
        `import * as orm from "../../src/index.ts";
import { ${server ? "postgres" : "sqlite"} } from "../../src/${server ? "postgres" : "sqlite"}.ts";
const driver = ${server ? `postgres(${JSON.stringify(server)})` : `sqlite({ filename: ${JSON.stringify(file)} })`};
const { defineDatabase, table, view, index, unique, check, uuid, text, boolean, integer, bigInt, real, doublePrecision, numeric, json, date, timestamp, bytes } = orm;
${body}
`,
      );
    },
    /** Adds a hand-written migration after the existing ones. */
    async write(sql: string, transactional = true) {
      const files = (await fs.readdir(migrations)).filter((name) => name.endsWith(".sql")).sort();
      const parent = files.at(-1)?.slice(0, -4) ?? "none";
      // After the last one, and before any id the CLI makes later.
      const id = files.length === 0 ? "00000000000000000000000000" : `${parent}A`;
      await fs.writeFile(
        path.join(migrations, `${id}.sql`),
        `-- askr:id ${id}\n-- askr:parent ${parent}\n-- askr:transactional ${transactional}\n-- askr:risk review\n\n${sql}\n`,
      );
      return id;
    },
    async files() {
      return (await fs.readdir(migrations)).filter((name) => name.endsWith(".sql")).sort();
    },
    async last() {
      const name = (await this.files()).at(-1)!;
      return fs.readFile(path.join(migrations, name), "utf8");
    },
    apply() {
      return run("migration", "apply", "--database", "default", "--yes");
    },
    query<Row = Record<string, unknown>>(sql: string): Row[] {
      const database = new DatabaseSync(file);
      try {
        return database.prepare(sql).all() as Row[];
      } finally {
        database.close();
      }
    },
    execute(sql: string) {
      const database = new DatabaseSync(file);
      try {
        database.exec(sql);
      } finally {
        database.close();
      }
    },
    remove: () => fs.rm(root, { recursive: true, force: true }),
  };
}

export type SqliteProject = Awaited<ReturnType<typeof sqliteProject>>;
