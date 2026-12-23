import { afterEach, describe, expect, it } from "vite-plus/test";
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
});
