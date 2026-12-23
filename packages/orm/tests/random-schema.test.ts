import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { sqliteProject, type SqliteProject } from "./fixtures/sqlite-project.fixture";

/**
 * Small random schemas: what `generate` writes is applied and then found unchanged, and one
 * random change to the database or the definition is noticed. The seeds are fixed. For a wider
 * search set ASKR_ORM_SCHEMA_SEEDS to a count, and ASKR_ORM_SCHEMA_SEED to the first seed.
 */
const FIRST = Number(process.env.ASKR_ORM_SCHEMA_SEED ?? 1);
const COUNT = Number(process.env.ASKR_ORM_SCHEMA_SEEDS ?? 0);
const url = process.env.ASKR_ORM_TEST_DATABASE_URL;

type Random = <T>(values: readonly T[]) => T;

function random(seed: number): Random {
  let state = seed * 2654435761;
  return (values) => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return values[((state ^ (state >>> 14)) >>> 0) % values.length]!;
  };
}

/** Builder, a sample value, defaults, and a name for how the database stores the type. */
const TYPES = {
  integer: ["1", ["1", "-2", "(1 + 2) * 3"], "integer"],
  bigInt: ["1", ["5"], "bigint"],
  text: ["'a'", ["'x'", "''", "'it''s'", "lower('A')", "NULL"], "text"],
  boolean: ["true", ["true", "false"], "boolean"],
  uuid: ["'00000000-0000-0000-0000-000000000001'", [], "uuid"],
  real: ["1.5", ["1.5"], "real"],
  doublePrecision: ["2.5", ["0.25"], "double"],
  numeric: ["1", ["0"], "numeric"],
  timestamp: ["'2020-01-01 00:00:00'", ["CURRENT_TIMESTAMP"], "timestamp"],
  date: ["'2020-01-01'", ["'2021-02-03'"], "date"],
  json: ["'{}'", ["'[]'"], "json"],
  bytes: ["'\\x00'", [], "bytes"],
} as const;
type Type = keyof typeof TYPES;
const SQLITE_STORAGE: Record<Type, string> = {
  integer: "integer",
  bigInt: "integer",
  boolean: "integer",
  text: "text",
  uuid: "text",
  timestamp: "text",
  date: "text",
  json: "text",
  real: "real",
  doublePrecision: "real",
  numeric: "numeric",
  bytes: "blob",
};

interface Column {
  readonly property: string;
  readonly name: string;
  type: Type;
  notNull: boolean;
  primaryKey: boolean;
  unique: boolean;
  default?: string | undefined;
  generated?: string | undefined;
  references?: string | undefined;
}
interface Table {
  readonly name: string;
  columns: Column[];
  checks: string[];
  uniques: string[][];
  indexes: { columns: string[]; unique: boolean; partial: boolean }[];
}
interface Schema {
  tables: Table[];
  views: { name: string; table: string; column: string }[];
}

const COLUMN_NAMES = [
  ["createdAt", "created_at"],
  ["isActive", "is_active"],
  ["ownerID", "owner_id"],
  ["label", "label"],
  ["select", "select"],
  ["spaced", "has space"],
  ["quoted", 'say "hi"'],
  ["value", "value"],
] as const;
const TABLE_NAMES = ["first", "userAccounts", "order", "has space"];
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const comparable = (column: Column) => column.type !== "json";

function createColumn(pick: Random, [property, name]: readonly [string, string]): Column {
  const type = pick(Object.keys(TYPES) as Type[]);
  const defaults: readonly string[] = TYPES[type][1];
  const value = defaults.length > 0 && pick([true, false]) ? pick(defaults) : undefined;
  return {
    property,
    name,
    type,
    notNull: value !== undefined && value !== "NULL" && pick([true, false]),
    primaryKey: false,
    unique: comparable({ type } as Column) && pick([true, false, false, false, false]),
    default: value,
  };
}

function createTable(pick: Random, name: string, earlier: readonly Table[]): Table {
  const key = (property: string): Column => ({
    property,
    name: property,
    type: pick(["integer", "uuid", "text"] as const),
    notNull: true,
    primaryKey: true,
    unique: false,
  });
  const composite = pick([true, false, false, false]);
  const names = [...COLUMN_NAMES];
  const columns = [key("id"), ...(composite ? [key("part")] : [])];
  for (let count = pick([1, 2, 3]); count > 0; count -= 1) {
    const chosen = pick(names);
    names.splice(names.indexOf(chosen), 1);
    columns.push(createColumn(pick, chosen));
  }
  for (const parent of earlier) {
    if (parent.columns.filter((column) => column.primaryKey).length > 1 || pick([true, false]))
      continue;
    columns.push({
      property: `ref${parent.name}`,
      name: `ref_${parent.name}`,
      type: parent.columns[0]!.type,
      notNull: false,
      primaryKey: false,
      unique: false,
      references: parent.name,
    });
  }
  const counted = columns.find((column) => column.type === "integer" && !column.references);
  if (counted && pick([true, false, false]))
    columns.push({
      property: "doubled",
      name: "doubled",
      type: "integer",
      notNull: false,
      primaryKey: false,
      unique: false,
      generated: `${quote(counted.name)} * 2`,
    });
  const usable = columns.filter((column) => comparable(column) && !column.generated);
  return {
    name,
    columns,
    checks: pick([true, false]) ? [pick(usable).name] : [],
    // A unique over the composite key would be the key: SQLite keeps only one index for both.
    uniques:
      usable.length > (composite ? 2 : 1) && pick([true, false, false])
        ? [[usable[0]!.name, usable.at(-1)!.name]]
        : [],
    indexes: pick([true, false])
      ? [
          {
            columns: [pick(usable).name],
            unique: pick([true, false]),
            partial: pick([true, false]),
          },
        ]
      : [],
  };
}

function createSchema(pick: Random): Schema {
  const tables: Table[] = [];
  for (const name of TABLE_NAMES.slice(0, pick([1, 2, 3])))
    tables.push(createTable(pick, name, tables));
  const table = pick(tables);
  const views = pick([true, false])
    ? [{ name: "a view", table: table.name, column: pick(table.columns).name }]
    : [];
  return { tables, views };
}

function source(schema: Schema): string {
  const tables = schema.tables.map((table, position) => {
    const columns = table.columns.map((column) => {
      let code = `${column.type}().name(${JSON.stringify(column.name)})`;
      if (column.primaryKey) code += ".primaryKey()";
      else if (column.notNull) code += ".notNull()";
      if (column.unique) code += ".unique()";
      if (column.default !== undefined) code += `.default(${JSON.stringify(column.default)})`;
      if (column.generated) code += `.generatedAlwaysAs(${JSON.stringify(column.generated)})`;
      if (column.references) {
        const parent = schema.tables.findIndex((entry) => entry.name === column.references);
        code += `.references((): orm.AnyColumn => t${parent}[${JSON.stringify("id")}])`;
      }
      return `${JSON.stringify(column.property)}: ${code}`;
    });
    const constraints = [
      ...table.checks.map(
        (name) =>
          `check(${JSON.stringify(`${quote(name)} IS NULL OR ${quote(name)} = ${quote(name)}`)})`,
      ),
      ...table.uniques.map((names) => `unique(${JSON.stringify(names)})`),
      ...table.indexes.map(
        (entry) =>
          `index(${JSON.stringify(entry.columns.map(quote))}, ${JSON.stringify({
            unique: entry.unique,
            ...(entry.partial ? { where: `${quote(entry.columns[0]!)} IS NOT NULL` } : {}),
          })})`,
      ),
    ];
    return `const t${position} = table(${JSON.stringify(table.name)}, { ${columns.join(", ")} }, { constraints: [${constraints.join(", ")}] });`;
  });
  const views = schema.views.map(
    (entry) =>
      `view(${JSON.stringify(entry.name)}, ${JSON.stringify(`SELECT ${quote(entry.column)} FROM ${quote(entry.table)}`)})`,
  );
  return `${tables.join("\n")}
export default defineDatabase({ driver, tables: { ${schema.tables.map((_, i) => `t${i}`).join(", ")} }, views: [${views.join(", ")}] });`;
}

/** Whether something besides the column itself names it, so it cannot simply be changed. */
function used(schema: Schema, table: Table, column: Column): boolean {
  return (
    column.primaryKey ||
    column.references !== undefined ||
    table.checks.includes(column.name) ||
    table.uniques.some((names) => names.includes(column.name)) ||
    table.indexes.some((entry) => entry.columns.includes(column.name)) ||
    table.columns.some((other) => other.generated?.includes(quote(column.name))) ||
    schema.views.some((entry) => entry.table === table.name && entry.column === column.name)
  );
}

interface Change {
  readonly label: string;
  readonly apply: () => void;
}

/** Every single real change that can be made to the definition of `schema`. */
function declarationChanges(pick: Random, schema: Schema, sqlite: boolean): Change[] {
  const changes: Change[] = [];
  const add = (label: string, apply: () => void) => changes.push({ label, apply });
  const storage = (type: Type) => (sqlite ? SQLITE_STORAGE[type] : TYPES[type][2]);
  for (const table of schema.tables) {
    const usable = table.columns.filter((column) => comparable(column) && !column.generated);
    add(`add a column to ${table.name}`, () =>
      table.columns.push({ ...createColumn(pick, ["added", "added"]), unique: false }),
    );
    add(`add a unique column to ${table.name}`, () =>
      table.columns.push({
        ...createColumn(pick, ["added", "added"]),
        type: "text",
        default: undefined,
        notNull: false,
        unique: true,
      }),
    );
    add(`add a check to ${table.name}`, () => {
      const target = usable.find((column) => !table.checks.includes(column.name))!;
      if (target) table.checks.push(target.name);
      else table.checks = [];
    });
    if (table.checks.length) add(`drop a check of ${table.name}`, () => (table.checks = []));
    if (table.uniques.length) add(`drop a unique of ${table.name}`, () => (table.uniques = []));
    add(`add an index to ${table.name}`, () =>
      table.indexes.push({
        columns: [usable.at(-1)!.name],
        unique: false,
        partial: table.indexes.length > 0,
      }),
    );
    for (const entry of table.indexes) {
      add(`drop an index of ${table.name}`, () =>
        table.indexes.splice(table.indexes.indexOf(entry), 1),
      );
      add(`toggle an index's uniqueness in ${table.name}`, () => (entry.unique = !entry.unique));
      add(`toggle an index's predicate in ${table.name}`, () => (entry.partial = !entry.partial));
    }
    for (const column of table.columns) {
      const label = `${table.name}.${column.name}`;
      if (!used(schema, table, column)) {
        add(`drop ${label}`, () => table.columns.splice(table.columns.indexOf(column), 1));
        if (!column.generated) {
          const other = (Object.keys(TYPES) as Type[]).find(
            (type) => storage(type) !== storage(column.type) && comparable({ type } as Column),
          )!;
          add(`change the type of ${label}`, () => {
            column.type = other;
            column.default = undefined;
            column.notNull = false;
            column.unique = false;
          });
        }
      }
      if (column.references)
        add(`drop the reference of ${label}`, () => (column.references = undefined));
      if (column.primaryKey || column.generated) continue;
      add(`toggle NOT NULL on ${label}`, () => (column.notNull = !column.notNull));
      const defaults: readonly string[] = TYPES[column.type][1];
      const next = defaults.find((value) => value !== column.default && value !== "NULL");
      if (next && !column.references)
        add(`change the default of ${label}`, () => (column.default = next));
      if (column.default !== undefined && column.default !== "NULL")
        add(`drop the default of ${label}`, () => {
          column.default = undefined;
          column.notNull = false;
        });
      if (column.unique) add(`drop the unique of ${label}`, () => (column.unique = false));
    }
  }
  add("add a table", () => schema.tables.push(createTable(pick, "added", schema.tables)));
  const loose = schema.tables.filter(
    (table) =>
      schema.tables.length > 1 &&
      !schema.views.some((entry) => entry.table === table.name) &&
      !schema.tables.some((other) =>
        other.columns.some((column) => column.references === table.name),
      ),
  );
  for (const table of loose)
    add(`drop ${table.name}`, () => schema.tables.splice(schema.tables.indexOf(table), 1));
  if (schema.views.length) {
    add("drop the view", () => (schema.views = []));
    add("change the view", () => {
      const table = schema.tables.find((entry) => entry.name === schema.views[0]!.table)!;
      schema.views[0]!.column = table.columns.find(
        (column) => column.name !== schema.views[0]!.column,
      )!.name;
    });
  } else
    add("add a view", () =>
      schema.views.push({ name: "added view", table: schema.tables[0]!.name, column: "id" }),
    );
  return changes;
}

/** Single real changes made by a later migration that the definition knows nothing about. */
function databaseChanges(schema: Schema, sqlite: boolean): [string, string][] {
  const changes: [string, string][] = [["an extra table", "CREATE TABLE extra (id integer)"]];
  for (const table of schema.tables) {
    const name = quote(table.name);
    changes.push(
      [`an extra column in ${table.name}`, `ALTER TABLE ${name} ADD COLUMN extra integer`],
      [`an extra index on ${table.name}`, `CREATE INDEX extra_index ON ${name} ("id")`],
    );
    if (!schema.views.length)
      changes.push([`a renamed table ${table.name}`, `ALTER TABLE ${name} RENAME TO renamed`]);
    for (const column of table.columns) {
      const target = `ALTER TABLE ${name} RENAME COLUMN ${quote(column.name)} TO renamed`;
      changes.push([`a renamed column ${table.name}.${column.name}`, target]);
      if (!used(schema, table, column))
        changes.push([
          `a dropped column ${table.name}.${column.name}`,
          `ALTER TABLE ${name} DROP COLUMN ${quote(column.name)}`,
        ]);
      if (!sqlite && !column.generated && !column.primaryKey) {
        const alter = `ALTER TABLE ${name} ALTER COLUMN ${quote(column.name)}`;
        changes.push([
          `toggled NOT NULL on ${table.name}.${column.name}`,
          `${alter} ${column.notNull ? "DROP" : "SET"} NOT NULL`,
        ]);
        if (column.default !== undefined && column.default !== "NULL")
          changes.push([
            `a dropped default on ${table.name}.${column.name}`,
            `${alter} DROP DEFAULT`,
          ]);
      }
    }
  }
  if (schema.views.length) changes.push(["a dropped view", 'DROP VIEW "a view"']);
  return changes;
}

/** One row in every table, each reference pointing at its parent's row. */
function rows(schema: Schema, sqlite: boolean): string[] {
  return schema.tables.map((table) => {
    const columns = table.columns.filter((column) => !column.generated);
    const values = columns.map((column) =>
      column.type === "bytes" && sqlite ? "x'00'" : TYPES[column.type][0],
    );
    return `INSERT INTO ${quote(table.name)} (${columns.map((column) => quote(column.name)).join(", ")}) VALUES (${values.join(", ")})`;
  });
}

interface Target {
  readonly project: SqliteProject;
  execute(sql: string): Promise<void>;
  count(table: string): Promise<number>;
}

async function check(seed: number, target: Target, sqlite: boolean) {
  const pick = random(seed);
  const schema = createSchema(pick);
  const { project } = target;
  const context = () => `seed ${seed}\n${source(schema)}`;
  const succeeds = async (...args: string[]) => {
    const result = await project.run(...args);
    expect(result.code, `${args.join(" ")}: ${result.output}\n${context()}`).toBe(0);
    return result.output;
  };
  const apply = () => succeeds("migration", "apply", "--database", "default", "--yes");
  await project.define(source(schema));
  await succeeds("generate");
  await apply();
  expect(await succeeds("generate"), context()).toBe("default: unchanged");
  await succeeds("validate");
  for (const row of rows(schema, sqlite)) await target.execute(row);
  const tables = schema.tables.map((table) => table.name);

  if (pick([true, false, false])) {
    const [label, sql] = pick(databaseChanges(schema, sqlite));
    await project.write(`${sql};`);
    const result = await project.run("validate");
    expect(result.code, `${label}: ${result.output}\n${context()}`).toBe(1);
    const generated = await project.run("generate");
    expect(generated.output, `${label}\n${context()}`).not.toBe("default: unchanged");
    return;
  }

  const change = pick(declarationChanges(pick, schema, sqlite));
  change.apply();
  await project.define(source(schema));
  const generated = await project.run("generate");
  expect(generated.output, `${change.label}\n${context()}`).not.toBe("default: unchanged");
  // Either the change is refused, or the migration applies to real rows and settles.
  if (generated.code !== 0) return;
  await apply();
  expect(await succeeds("generate"), `${change.label}\n${context()}`).toBe("default: unchanged");
  for (const name of tables) expect(await target.count(name), context()).toBe(1);
}

const seeds = (quick: number) =>
  Array.from({ length: COUNT || quick }, (_, index) => FIRST + index);

describe("random schemas on SQLite", () => {
  it.each(seeds(8))(
    "seed %i",
    async (seed) => {
      const project = await sqliteProject();
      try {
        await check(
          seed,
          {
            project,
            execute: async (sql) => project.execute(sql),
            count: async (table) =>
              project.query<{ count: number }>(`SELECT count(*) AS count FROM ${quote(table)}`)[0]!
                .count,
          },
          true,
        );
      } finally {
        await project.remove();
      }
    },
    30_000,
  );
});

(url ? describe : describe.skip)("random schemas on PostgreSQL", () => {
  // Databases of its own: the suite erases them, and other files share the configured ones.
  const name = `askr_orm_schema_${process.pid}`;
  const database = (suffix: string) => {
    const target = new URL(url!);
    target.pathname = `/${name}${suffix}`;
    return target.href;
  };
  const administer = async (...statements: string[]) => {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.end();
    }
  };
  const drop = [
    `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
    `DROP DATABASE IF EXISTS ${name}_shadow WITH (FORCE)`,
  ];
  beforeAll(() => administer(...drop, `CREATE DATABASE ${name}`, `CREATE DATABASE ${name}_shadow`));
  afterAll(() => administer(...drop));

  it.each(seeds(4))(
    "seed %i",
    async (seed) => {
      const project = await sqliteProject({ url: database(""), shadowUrl: database("_shadow") });
      const client = new Client({ connectionString: database("") });
      await client.connect();
      try {
        await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
        await check(
          seed,
          {
            project,
            execute: async (sql) => void (await client.query(sql)),
            count: async (table) =>
              (await client.query(`SELECT count(*)::integer AS count FROM ${quote(table)}`)).rows[0]
                .count,
          },
          false,
        );
      } finally {
        await client.end();
        await project.remove();
      }
    },
    60_000,
  );
});
