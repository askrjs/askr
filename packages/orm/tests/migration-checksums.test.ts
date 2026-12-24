import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createMigrationsApi } from "../src/migrations";
import { sqlite } from "../src/sqlite";
import { sqliteProject, type SqliteProject } from "./fixtures/sqlite-project.fixture";

const projects: SqliteProject[] = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((project) => project.remove()));
});

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const lf = "CREATE TABLE a (id integer);\nCREATE TABLE b (id integer);\n";
const crlf = lf.replaceAll("\n", "\r\n");

describe("migration checksums and line endings", { timeout: 30_000 }, () => {
  it.each([
    ["LF", "CRLF"],
    ["CRLF", "LF"],
  ])("applies a %s file and accepts it checked out with %s", async (before) => {
    const target = await sqliteProject();
    projects.push(target);
    await target.define("export default defineDatabase({ driver, tables: {} });");
    await target.write("CREATE TABLE a (id integer);\nCREATE TABLE b (id integer);");
    const [name] = await target.files();
    const file = path.join(target.migrations, name!);
    const unix = await fs.readFile(file, "utf8");
    const windows = unix.replaceAll("\n", "\r\n");
    await fs.writeFile(file, before === "LF" ? unix : windows);
    expect((await target.run("migration", "apply", "--yes")).code).toBe(0);
    await fs.writeFile(file, before === "LF" ? windows : unix);
    const status = await target.run("migration", "status");
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain("1 applied, 0 pending");
  });

  // Earlier releases recorded the checksum of the file's bytes.
  it.each([
    ["CRLF history, LF bundle", crlf, lf, hash(lf)],
    ["CRLF history, CRLF bundle", crlf, crlf, hash(lf)],
    ["LF history, CRLF bundle", lf, crlf, hash(lf)],
    ["mixed history, unchanged bundle", `-- a\r\n${lf}`, `-- a\r\n${lf}`, hash(`-- a\n${lf}`)],
  ])("accepts a stored checksum: %s", async (_name, applied, sql, checksum) => {
    const adapter = await sqlite({ filename: ":memory:" }).open();
    const entry = { id: "01", parent: null, transactional: true };
    await createMigrationsApi(adapter, {
      migrations: [{ ...entry, sql: applied, checksum: hash(applied) }],
    }).apply();
    const api = createMigrationsApi(adapter, { migrations: [{ ...entry, sql, checksum }] });
    await expect(api.plan()).resolves.toMatchObject({ pending: [] });
    await expect(api.apply()).resolves.toEqual({ applied: [] });
    await adapter.close!();
  });

  it("still reports an edited migration", async () => {
    const adapter = await sqlite({ filename: ":memory:" }).open();
    const entry = { id: "01", parent: null, transactional: true };
    await createMigrationsApi(adapter, {
      migrations: [{ ...entry, sql: lf, checksum: hash(lf) }],
    }).apply();
    const edited = `${lf}-- edited\n`;
    await expect(
      createMigrationsApi(adapter, {
        migrations: [{ ...entry, sql: edited, checksum: hash(edited) }],
      }).plan(),
    ).rejects.toThrow(/checksum drift/);
    await adapter.close!();
  });
});
