import fs from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { describe, expect, it } from "vite-plus/test";
import { postgres } from "../src/postgres";
import { runDatabaseCli, type SchemaSnapshot, type SchemaWarning } from "../src/tooling-impl";

const targetUrl = process.env.ASKR_ORM_TEST_DATABASE_URL;
const shadowUrl = process.env.ASKR_ORM_TEST_SHADOW_URL;
const postgresTests = targetUrl && shadowUrl ? describe : describe.skip;

postgresTests("real PostgreSQL tooling", () => {
  it("refuses to reset the actual target through a different URL spelling", async () => {
    const pool = new Pool({ connectionString: targetUrl });
    const alias = new URL(targetUrl!);
    alias.searchParams.set("application_name", "askr-alias-guard");
    const scratch = await postgres({ url: targetUrl!, shadowUrl: alias.href }).shadow();
    try {
      await pool.query("CREATE TABLE askr_tooling_target_guard (value text)");
      await pool.query("INSERT INTO askr_tooling_target_guard VALUES ('preserve me')");
      await expect(scratch.reset()).rejects.toThrow(/target|distinct|separate/i);
      expect((await pool.query("SELECT value FROM askr_tooling_target_guard")).rows).toEqual([
        { value: "preserve me" },
      ]);
    } finally {
      await scratch.close?.();
      await pool.query("DROP TABLE IF EXISTS askr_tooling_target_guard");
      await pool.end();
    }
  });

  it("resets only scratch and returns a physical, deterministic schema snapshot", async () => {
    const scratch = await postgres({ url: targetUrl!, shadowUrl: shadowUrl! }).shadow();
    try {
      await scratch.reset();
      expect(await scratch.introspect()).toEqual({ version: 1, enums: [], tables: [], views: [] });
      await scratch.execute(`
        CREATE SCHEMA "catalog #%";
        CREATE TYPE "catalog #%".status AS ENUM ('new', 'it''s ready');
        CREATE TABLE "catalog #%".users (
          id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
          email varchar(100) NOT NULL UNIQUE,
          status "catalog #%".status,
          slug text GENERATED ALWAYS AS (lower(email)) STORED,
          CONSTRAINT positive_length CHECK (length(email) > 0)
        );
        CREATE INDEX lower_email ON "catalog #%".users (lower(email)) WHERE status IS NOT NULL;
        CREATE VIEW "catalog #%".emails AS SELECT email FROM "catalog #%".users;
      `);
      const snapshot = (await scratch.introspect()) as SchemaSnapshot;
      expect(snapshot.version).toBe(1);
      expect(snapshot.enums).toEqual([
        { schema: "catalog #%", name: "status", values: ["new", "it's ready"] },
      ]);
      expect(snapshot.tables).toHaveLength(1);
      expect(snapshot.tables[0]).toMatchObject({ schema: "catalog #%", name: "users" });
      expect(snapshot.tables[0]!.columns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "email",
            dataType: "character varying(100)",
            nullable: false,
          }),
          expect.objectContaining({ name: "id", primaryKey: true, default: "gen_random_uuid()" }),
          expect.objectContaining({ name: "slug", generated: expect.any(String) }),
        ]),
      );
      expect(snapshot.tables[0]!.constraints).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "check", name: "positive_length" }),
          expect.objectContaining({
            kind: "index",
            name: "lower_email",
            where: expect.any(String),
          }),
          expect.objectContaining({ kind: "unique", columns: ["email"] }),
        ]),
      );
      expect(snapshot.views).toEqual([
        expect.objectContaining({ name: "emails", query: expect.stringContaining("email") }),
      ]);
      expect(await scratch.introspect()).toEqual(snapshot);
      await scratch.reset();
      expect(await scratch.introspect()).toEqual({ version: 1, enums: [], tables: [], views: [] });
    } finally {
      await scratch.close?.();
    }
  });

  it("describes output and parameters without executing reads or writes, and recovers errors", async () => {
    const scratch = await postgres({
      url: targetUrl!,
      shadowUrl: shadowUrl!,
      pool: { max: 1 },
    }).shadow();
    try {
      await scratch.reset();
      await scratch.execute(
        "CREATE TABLE users (id integer PRIMARY KEY, label text); CREATE SEQUENCE description_side_effect",
      );
      const result = await scratch.describe("SELECT id, label, $1::text AS input FROM users", [
        "input",
      ]);
      expect(result).toEqual({
        parameters: ["input"],
        columns: [
          { name: "id", dataType: "integer", nullable: true },
          { name: "label", dataType: "text", nullable: true },
          { name: "input", dataType: "text", nullable: true },
        ],
      });
      expect(
        await scratch.describe("SELECT nextval('description_side_effect') AS value", []),
      ).toMatchObject({ columns: [{ name: "value", dataType: "bigint" }] });
      expect(
        await scratch.describe("INSERT INTO users VALUES ($1::integer, 'ignored') RETURNING id", [
          "id",
        ]),
      ).toMatchObject({ columns: [{ name: "id", dataType: "integer" }] });
      await expect(scratch.describe("SELECT absent FROM users", [])).rejects.toThrow();
      await expect(
        scratch.describe("SELECT 1; INSERT INTO users VALUES (1, 'batch must never execute')", []),
      ).rejects.toThrow(/multiple commands/);
      expect(await scratch.describe("SELECT id FROM users", [])).toMatchObject({
        columns: [{ name: "id" }],
      });
      const observer = new Pool({ connectionString: shadowUrl });
      try {
        expect((await observer.query("SELECT count(*)::integer AS count FROM users")).rows).toEqual(
          [{ count: 0 }],
        );
        expect(
          (await observer.query("SELECT is_called FROM description_side_effect")).rows,
        ).toEqual([{ is_called: false }]);
      } finally {
        await observer.end();
      }
    } finally {
      await scratch.close?.();
    }
  });

  it("generates, validates, no-op regenerates and rejects stale artifacts against real PostgreSQL", async () => {
    const root = await fs.mkdtemp(
      path.join(path.resolve(import.meta.dirname, ".."), ".orm-pg-fixture- #% "),
    );
    const directory = path.join(root, "database");
    const messages: string[] = [];
    const io = {
      log: (v: unknown = "") => messages.push(String(v)),
      error: (v: unknown = "") => messages.push(`ERROR ${v}`),
    };
    const run = (command: string) => runDatabaseCli([command], { cwd: root, io });
    try {
      await fs.mkdir(directory);
      await fs.writeFile(
        path.join(directory, "index.ts"),
        `
import { defineDatabase, defineQuery, table, text, uuid, integer } from "../../src/index.ts";
import { postgres } from "../../src/postgres.ts";
const users = table("users", { id: uuid().primaryKey().defaultRandom(), emailAddress: text().name("email").notNull().unique() });
const events = table("events", { id: integer().primaryKey(), userId: uuid().name("user_id").references(() => users.id), payload: text() });
const byEmail = defineQuery<{ email: string }>("users.by-email")\`SELECT id, email FROM users WHERE email = \${"email"}\`;
export default defineDatabase({ driver: postgres({ url: ${JSON.stringify(targetUrl)}, shadowUrl: ${JSON.stringify(shadowUrl)}, pool: { max: 1 } }), tables: { users, events }, queries: { byEmail } });
`,
      );
      expect(await run("generate"), messages.join("\n")).toBe(0);
      const files = await fs.readdir(path.join(directory, "migrations"));
      expect(files).toHaveLength(1);
      const artifactPath = path.join(directory, "generated.ts");
      const generated = await fs.readFile(artifactPath, "utf8");
      expect(generated).toContain('readonly "id": string | null;');
      expect(generated).toContain('readonly "email": string | null;');
      expect(await run("validate"), messages.join("\n")).toBe(0);
      const migrationPath = path.join(directory, "migrations", files[0]!);
      const migration = await fs.readFile(migrationPath, "utf8");
      await fs.writeFile(migrationPath, `${migration}\nALTER TABLE users ADD COLUMN drift text;\n`);
      expect(await run("validate")).toBe(1);
      expect(messages.at(-1)).toMatch(/history does not produce/);
      expect(await fs.readFile(artifactPath, "utf8")).toBe(generated);
      await fs.writeFile(migrationPath, `${migration}\nSELECT 1 / 0;\n`);
      expect(await run("generate")).toBe(1);
      expect(messages.at(-1)).toMatch(/division by zero/);
      expect(await fs.readFile(artifactPath, "utf8")).toBe(generated);
      expect(await fs.readdir(path.join(directory, "migrations"))).toEqual(files);
      await fs.writeFile(migrationPath, migration);
      expect(await run("validate"), messages.join("\n")).toBe(0);
      expect(await run("generate"), messages.join("\n")).toBe(0);
      expect(messages.at(-1)).toBe("default: unchanged");
      expect(await fs.readdir(path.join(directory, "migrations"))).toEqual(files);
      expect(await fs.readFile(artifactPath, "utf8")).toBe(generated);
      await fs.writeFile(artifactPath, `${generated}// stale\n`);
      expect(await run("validate")).toBe(1);
      expect(messages.at(-1)).toMatch(/stale/);
      await fs.writeFile(artifactPath, generated);
      expect(await run("validate"), messages.join("\n")).toBe(0);
      const entryPath = path.join(directory, "index.ts");
      const originalEntry = await fs.readFile(entryPath, "utf8");
      const expanded = originalEntry
        .replace(
          "export default defineDatabase",
          `
const zTags = table("z_tags", { id: integer().primaryKey(), label: text() });
const aPosts = table("a_posts", { id: integer().primaryKey(), tagId: integer().references(() => zTags.id) });
export default defineDatabase`,
        )
        .replace("tables: { users, events }", "tables: { users, events, aPosts, zTags }");
      await fs.writeFile(entryPath, expanded);
      expect(await run("generate"), messages.join("\n")).toBe(0);
      expect(await run("validate"), messages.join("\n")).toBe(0);
      expect(await run("generate"), messages.join("\n")).toBe(0);
      expect(messages.at(-1)).toBe("default: unchanged");
      expect(await fs.readdir(path.join(directory, "migrations"))).toHaveLength(2);
      const renamed = expanded
        .replace('.name("email")', '.name("contact_email").renamedFrom("email")')
        .replace(
          "SELECT id, email FROM users WHERE email",
          "SELECT id, contact_email FROM users WHERE contact_email",
        );
      await fs.writeFile(entryPath, renamed);
      expect(await run("generate"), messages.join("\n")).toBe(0);
      expect(await run("validate"), messages.join("\n")).toBe(0);
      expect(await run("generate"), messages.join("\n")).toBe(0);
      expect(messages.at(-1)).toBe("default: unchanged");
      expect(await fs.readdir(path.join(directory, "migrations"))).toHaveLength(3);
      const renamedArtifact = await fs.readFile(artifactPath, "utf8");
      await fs.writeFile(entryPath, renamed.replace("SELECT id, contact_email", "SELECT id, id"));
      expect(await run("generate")).toBe(1);
      expect(messages.at(-1)).toMatch(/duplicate output column/i);
      expect(await fs.readFile(artifactPath, "utf8")).toBe(renamedArtifact);
      await fs.writeFile(entryPath, renamed);
      expect(await run("validate"), messages.join("\n")).toBe(0);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("qualifies composite keys, quoted enums, native expressions and query value types", async () => {
    const root = await fs.mkdtemp(
      path.join(path.resolve(import.meta.dirname, ".."), ".orm-pg-complex-"),
    );
    const directory = path.join(root, "database");
    const messages: string[] = [];
    const io = {
      log: (v: unknown = "") => messages.push(String(v)),
      error: (v: unknown = "") => messages.push(`ERROR ${v}`),
    };
    try {
      await fs.mkdir(directory);
      await fs.writeFile(
        path.join(directory, "index.ts"),
        `
import { defineDatabase, defineQuery, table, text, integer, numeric, bytes, index, check, view } from "../../src/index.ts";
import { postgres, postgresEnum, postgresType } from "../../src/postgres.ts";
const status = postgresEnum('status " key', ['new', "it's ready"], { schema: "catalog #%" });
const entries = table("entries", {
  tenantId: integer().primaryKey(), id: integer().primaryKey(),
  state: status.column(), email: postgresType<string>("varchar(80)").notNull(),
  lowerEmail: text().generatedAlwaysAs("lower(email)"), amount: numeric(10, 2).default("0.00"), data: bytes(),
}, { schema: "catalog #%", constraints: [check("length(email) > 0", "email_nonempty"), index(["lower(email)"], { name: "lower_email", where: "state IS NOT NULL" })] });
const emails = view("emails", 'SELECT email FROM "catalog #%".entries', { schema: "catalog #%" });
const values = defineQuery<Record<never, never>>("values")\`SELECT 9007199254740993::bigint AS count, 1.25::numeric AS amount, true AS flag, DATE '2026-10-09' AS day, ARRAY[1,2] AS numbers\`;
export default defineDatabase({ driver: postgres({ url: ${JSON.stringify(targetUrl)}, shadowUrl: ${JSON.stringify(shadowUrl)}, pool: { max: 1 } }), tables: { entries }, enums: [status], views: [emails], queries: { values } });
`,
      );
      for (const command of ["generate", "validate", "generate"]) {
        expect(await runDatabaseCli([command], { cwd: root, io }), messages.join("\n")).toBe(0);
      }
      expect(messages.at(-1)).toBe("default: unchanged");
      expect(await fs.readdir(path.join(directory, "migrations"))).toHaveLength(1);
      const artifact = await fs.readFile(path.join(directory, "generated.ts"), "utf8");
      expect(artifact).toContain('readonly "count": string | null;');
      expect(artifact).toContain('readonly "amount": string | null;');
      expect(artifact).toContain('readonly "flag": boolean | null;');
      expect(artifact).toContain('readonly "day": Date | null;');
      expect(artifact).toContain('readonly "numbers": unknown | null;');
      const observer = new Pool({ connectionString: shadowUrl });
      try {
        const [row] = (
          await observer.query(
            "SELECT 9007199254740993::bigint AS count, 1.25::numeric AS amount, true AS flag, DATE '2026-10-09' AS day, ARRAY[1,2] AS numbers",
          )
        ).rows;
        expect(row.count).toBe("9007199254740993");
        expect(row.amount).toBe("1.25");
        expect(row.flag).toBe(true);
        expect(row.day).toBeInstanceOf(Date);
        expect(row.numbers).toEqual([1, 2]);
      } finally {
        await observer.end();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("fails closed if target cannot be reached and preserves existing scratch data", async () => {
    const unreachable = new URL(targetUrl!);
    unreachable.port = "1";
    const observer = new Pool({ connectionString: shadowUrl });
    const scratch = await postgres({
      url: unreachable.href,
      shadowUrl: shadowUrl!,
      pool: { connectionTimeoutMillis: 200 },
    }).shadow();
    try {
      await observer.query(
        "CREATE TABLE reset_guard (value text); INSERT INTO reset_guard VALUES ('preserve')",
      );
      await expect(scratch.reset()).rejects.toThrow();
      expect((await observer.query("SELECT value FROM reset_guard")).rows).toEqual([
        { value: "preserve" },
      ]);
    } finally {
      await scratch.close?.();
      await observer.query("DROP TABLE IF EXISTS reset_guard");
      await observer.end();
    }
  });

  it("serializes concurrent descriptions on one pooled connection and releases it on close", async () => {
    const scratch = await postgres({
      url: targetUrl!,
      shadowUrl: shadowUrl!,
      pool: { max: 1 },
    }).shadow();
    try {
      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          scratch.describe("SELECT $1::integer AS value", ["value"]),
        ),
      );
      for (const result of results)
        expect(result).toEqual({
          parameters: ["value"],
          columns: [{ name: "value", dataType: "integer", nullable: true }],
        });
    } finally {
      await scratch.close?.();
    }
    await scratch.close?.();
    await expect(scratch.introspect()).rejects.toThrow(/closed/);
  });

  it("rolls back failed reset and preserves its error and existing scratch data", async () => {
    const observer = new Pool({ connectionString: shadowUrl });
    const scratch = await postgres({
      url: targetUrl!,
      shadowUrl: shadowUrl!,
      pool: { options: "-c default_transaction_read_only=on" },
    }).shadow();
    try {
      await observer.query(
        "CREATE TABLE readonly_reset_guard (value text); INSERT INTO readonly_reset_guard VALUES ('preserve')",
      );
      await expect(scratch.reset()).rejects.toThrow(/read.only/i);
      expect((await observer.query("SELECT value FROM readonly_reset_guard")).rows).toEqual([
        { value: "preserve" },
      ]);
    } finally {
      await scratch.close?.();
      await observer.query("DROP TABLE IF EXISTS readonly_reset_guard");
      await observer.end();
    }
  });

  it("holds the scratch workflow lock until close, then lets another owner reset", async () => {
    const first = await postgres({
      url: targetUrl!,
      shadowUrl: shadowUrl!,
      pool: { max: 1 },
    }).shadow();
    const second = await postgres({
      url: targetUrl!,
      shadowUrl: shadowUrl!,
      pool: { max: 1 },
    }).shadow();
    const observer = new Pool({ connectionString: shadowUrl });
    let reset: Promise<void> | undefined;
    try {
      await first.reset();
      await first.execute("CREATE TABLE workflow_guard (value text)");
      reset = second.reset();
      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const result = await observer.query(
          "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        );
        if (result.rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      expect(
        (await observer.query("SELECT to_regclass('workflow_guard') AS relation")).rows[0].relation,
      ).toBe("workflow_guard");
      await first.close?.();
      await reset;
      expect(await second.introspect()).toEqual({ version: 1, enums: [], tables: [], views: [] });
    } finally {
      await first.close?.();
      await reset?.catch(() => undefined);
      await second.close?.();
      await observer.end();
    }
  });

  it.each([
    [
      "identity column",
      "CREATE TABLE odd (id integer GENERATED ALWAYS AS IDENTITY)",
      "IDENTITY",
      "id",
    ],
    ["materialized view", "CREATE MATERIALIZED VIEW odd AS SELECT 1 AS id", "MATERIALIZED", "odd"],
    [
      "foreign key action",
      "CREATE TABLE parent (id integer PRIMARY KEY); CREATE TABLE odd (id integer REFERENCES parent ON DELETE CASCADE ON UPDATE SET NULL)",
      "ON UPDATE SET NULL, ON DELETE CASCADE",
      "odd_id_fkey",
    ],
    [
      "composite foreign key",
      "CREATE TABLE parent (a integer, b integer, PRIMARY KEY (a, b)); CREATE TABLE odd (a integer, b integer, FOREIGN KEY (a, b) REFERENCES parent)",
      "COMPOSITE FOREIGN KEY",
      "odd_a_b_fkey",
    ],
    [
      "second foreign key on a column",
      "CREATE TABLE parent (id integer PRIMARY KEY); CREATE TABLE odd (id integer REFERENCES parent, CONSTRAINT again FOREIGN KEY (id) REFERENCES parent)",
      "SEVERAL FOREIGN KEYS",
      "again",
    ],
    [
      "included index",
      "CREATE TABLE odd (id integer, label text); CREATE INDEX included ON odd (id) INCLUDE (label)",
      "INCLUDE",
      "included",
    ],
    [
      "unvalidated check",
      "CREATE TABLE odd (id integer); ALTER TABLE odd ADD CONSTRAINT positive CHECK (id > 0) NOT VALID",
      "NOT VALID",
      "positive",
    ],
    [
      "nulls not distinct",
      "CREATE TABLE odd (id integer UNIQUE NULLS NOT DISTINCT)",
      "NULLS NOT DISTINCT",
      "odd_id_key",
    ],
    [
      "deferrable primary key",
      "CREATE TABLE odd (id integer PRIMARY KEY DEFERRABLE)",
      "DEFERRABLE",
      "odd_pkey",
    ],
    [
      "exclusion constraint",
      "CREATE TABLE odd (id integer, CONSTRAINT apart EXCLUDE USING btree (id WITH =))",
      "EXCLUDE",
      "apart",
    ],
    [
      "inheritance",
      "CREATE TABLE parent (id integer); CREATE TABLE odd () INHERITS (parent)",
      "INHERITANCE",
      "odd",
    ],
    [
      "partitioned table",
      "CREATE TABLE odd (id integer) PARTITION BY RANGE (id); CREATE TABLE odd_low PARTITION OF odd FOR VALUES FROM (0) TO (10)",
      "PARTITION",
      "odd_low",
    ],
    ["unlogged table", "CREATE UNLOGGED TABLE odd (id integer)", "UNLOGGED", "odd"],
    ["column collation", 'CREATE TABLE odd (id text COLLATE "C")', 'COLLATE "C"', "id"],
    [
      "view options",
      "CREATE VIEW odd WITH (security_invoker = true) AS SELECT 1 AS id",
      "VIEW OPTIONS",
      "security_invoker",
    ],
  ])("reads a %s and reports it by name", async (_name, sql, feature, named) => {
    const project = await historyProject(sql);
    try {
      await project.declare("");
      // An empty definition lacks the tables, so only the reading and its report are checked.
      await project.run("validate");
      expect(project.output()).not.toMatch(/cannot (be represented|diff)/);
      const reported = project.warnings.filter((warning) => warning.feature.includes(feature));
      expect(reported.length, JSON.stringify(project.warnings)).toBeGreaterThan(0);
      expect(JSON.stringify(reported)).toContain(named);
      expect(JSON.stringify(reported)).toContain("odd");
    } finally {
      await project.remove();
    }
  });
});

/** A project whose history is one hand-written migration. */
async function historyProject(history: string) {
  const root = await fs.mkdtemp(
    path.join(path.resolve(import.meta.dirname, ".."), ".orm-pg-features-"),
  );
  const directory = path.join(root, "database");
  const migrations = path.join(directory, "migrations");
  await fs.mkdir(migrations, { recursive: true });
  await fs.writeFile(
    path.join(migrations, "00000000000000000000000001.sql"),
    `-- askr:id 00000000000000000000000001\n-- askr:parent none\n-- askr:transactional true\n-- askr:risk review\n\n${history};\n`,
  );
  const messages: string[] = [];
  const warnings: SchemaWarning[] = [];
  let version = 0;
  return {
    warnings,
    output: () => messages.join("\n"),
    /** Each version is its own entry file, so that it is imported again. */
    async declare(body: string, tables = "", views = "") {
      version++;
      const file = `schema${version}.ts`;
      await fs.writeFile(
        path.join(directory, file),
        `import { defineDatabase, table, text, integer, bigInt, view } from "../../src/index.ts";
import { postgres } from "../../src/postgres.ts";
${body}
export default defineDatabase({ driver: postgres({ url: ${JSON.stringify(targetUrl)}, shadowUrl: ${JSON.stringify(shadowUrl)} }), tables: { ${tables} }, views: [${views}] });
`,
      );
      await fs.writeFile(
        path.join(directory, "index.ts"),
        `export { default } from "./${file}";\n`,
      );
    },
    async run(command: "validate" | "generate" | "migration create") {
      messages.length = 0;
      warnings.length = 0;
      return runDatabaseCli(command.split(" "), {
        cwd: root,
        io: {
          log: (value: unknown = "") => messages.push(String(value)),
          error: (value: unknown = "") => messages.push(`ERROR ${value}`),
        },
        onWarning: (warning) => warnings.push(warning),
      });
    },
    /** Writes SQL into the newest migration, as a person does after `migration create`. */
    async writeSql(sql: string) {
      const file = path.join(migrations, (await fs.readdir(migrations)).sort().at(-1)!);
      await fs.appendFile(file, `\n${sql}\n`);
    },
    async migrations() {
      const files = (await fs.readdir(migrations)).sort();
      return Promise.all(files.map((file) => fs.readFile(path.join(migrations, file), "utf8")));
    },
    remove: () => fs.rm(root, { recursive: true, force: true }),
  };
}

/** A history with features that a definition cannot declare, and the definition without them. */
const featureHistory = `
CREATE TABLE users (id integer PRIMARY KEY, email text NOT NULL, nickname text COLLATE "C",
  CONSTRAINT users_email_key UNIQUE (email) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE posts (id integer PRIMARY KEY,
  user_id integer CONSTRAINT posts_author REFERENCES users ON DELETE CASCADE, title text)`;

const featureSchema = `
const users = table("users", { id: integer().primaryKey(), email: text().notNull().unique(), nickname: text() });
const posts = table("posts", { id: integer().primaryKey(), userId: integer().name("user_id").references(() => users.id), title: text() });`;

postgresTests("PostgreSQL features a definition cannot declare", () => {
  it("validates, reports them and changes what does not touch them", async () => {
    const project = await historyProject(featureHistory);
    try {
      await project.declare(featureSchema, "users, posts");
      expect(await project.run("generate"), project.output()).toBe(0);
      expect(project.output()).toContain("default: unchanged");
      expect(await project.run("validate"), project.output()).toBe(0);
      expect(project.warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            table: "posts",
            column: "user_id",
            feature: "ON DELETE CASCADE",
            meaning: expect.stringContaining("posts_author"),
          }),
          expect.objectContaining({
            table: "users",
            feature: "DEFERRABLE",
            meaning: expect.stringContaining("users_email_key"),
          }),
          expect.objectContaining({ table: "users", column: "nickname", feature: 'COLLATE "C"' }),
        ]),
      );
      expect(project.warnings).toHaveLength(3);

      await project.declare(
        `${featureSchema.replace("title: text()", "title: text(), body: text()")}
const tags = table("tags", { id: integer().primaryKey(), postId: integer().references(() => posts.id) });`,
        "users, posts, tags",
      );
      expect(await project.run("generate"), project.output()).toBe(0);
      const added = (await project.migrations()).at(-1)!;
      expect(added).toContain('ADD COLUMN "body"');
      expect(added).not.toMatch(/DROP|users|user_id|nickname/);
      expect(await project.run("validate"), project.output()).toBe(0);
      expect(project.warnings).toHaveLength(3);
    } finally {
      await project.remove();
    }
  }, 30_000);

  it("renames tables and columns that have them", async () => {
    const project = await historyProject(featureHistory);
    try {
      await project.declare(
        `const users = table("people", { id: integer().name("person_id").renamedFrom("id").primaryKey(), email: text().name("mail").renamedFrom("email").notNull().unique(), nickname: text().name("alias").renamedFrom("nickname") }, { renamedFrom: "users" });
const posts = table("posts", { id: integer().primaryKey(), userId: integer().name("author_id").renamedFrom("user_id").references(() => users.id), title: text() });`,
        "users, posts",
      );
      expect(await project.run("generate"), project.output()).toBe(0);
      expect((await project.migrations()).at(-1)!).not.toMatch(/DROP/);
      expect(await project.run("validate"), project.output()).toBe(0);
      expect(project.warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ column: "author_id", feature: "ON DELETE CASCADE" }),
          expect.objectContaining({ table: "people", feature: "DEFERRABLE" }),
          expect.objectContaining({ column: "alias", feature: 'COLLATE "C"' }),
        ]),
      );
    } finally {
      await project.remove();
    }
  }, 30_000);

  it.each([
    [
      "the type of a column with its own collation",
      ["nickname: text()", 'nickname: integer().convertUsing("nickname::integer")'],
      /users\.nickname.*COLLATE "C"/,
    ],
    [
      "the nullability of a column with its own collation",
      ["nickname: text()", "nickname: text().notNull()"],
      /users\.nickname.*COLLATE "C"/,
    ],
    ["a column with its own collation away", [", nickname: text()", ""], /COLLATE "C"/],
    [
      "the type of a cascading foreign key column",
      [
        'userId: integer().name("user_id")',
        'userId: bigInt().name("user_id").convertUsing("user_id::bigint")',
      ],
      /posts_author.*ON DELETE CASCADE/,
    ],
    [
      "the type of a column a cascading foreign key references",
      [
        'users = table("users", { id: integer()',
        'users = table("users", { id: bigInt().convertUsing("id::bigint")',
      ],
      /posts_author.*ON DELETE CASCADE/,
    ],
    ["a cascading foreign key away", [".references(() => users.id)", ""], /posts_author/],
    [
      "the target of a cascading foreign key",
      ["references(() => users.id)", "references((): any => posts.id)"],
      /posts_author/,
    ],
    ["a deferrable unique constraint away", [".unique()", ""], /users_email_key.*DEFERRABLE/],
    [
      "the type of a deferrable unique column",
      ["email: text()", 'email: integer().convertUsing("1")'],
      /users_email_key.*DEFERRABLE/,
    ],
  ] as const)("stops before changing %s", async (_name, [from, to], error) => {
    const project = await historyProject(featureHistory);
    try {
      const changed = featureSchema.replace(from, to);
      expect(changed).not.toBe(featureSchema);
      await project.declare(changed, "users, posts");
      expect(await project.run("generate")).toBe(1);
      expect(project.output()).toMatch(error);
      expect(project.output()).toMatch(/by hand|migration create/);
      expect(await project.migrations()).toHaveLength(1);
    } finally {
      await project.remove();
    }
  });

  it.each([
    [
      "an INCLUDE index",
      "CREATE INDEX i ON t (a) INCLUDE (b)",
      'index(["a"], { name: "i" })',
      /t has INCLUDE.*index i\b/,
    ],
    [
      "a NOT VALID check",
      "ALTER TABLE t ADD CONSTRAINT i CHECK (b > 0) NOT VALID",
      'check("(b > 0)", "i")',
      /t has NOT VALID.*constraint i\b/,
    ],
  ])(
    "tells a dropped column of %s from an unrelated one",
    async (_name, sql, constraint, error) => {
      const project = await historyProject(
        `CREATE TABLE t (id integer PRIMARY KEY, a integer, b integer, extra integer); ${sql}`,
      );
      const declare = (columns: string, kept = constraint) =>
        project.declare(
          `import { index, check } from "../../src/index.ts";
const t = table("t", { id: integer().primaryKey(), a: integer(), ${columns} }, { constraints: [${kept}] });`,
          "t",
        );
      try {
        await declare("b: integer()");
        expect(await project.run("generate")).toBe(1);
        expect(project.output()).toContain(
          "Dropping t.extra requires an explicit manual migration.",
        );
        // A check that names the dropped column has to go with it.
        await declare("extra: integer()", constraint.startsWith("check") ? "" : constraint);
        expect(await project.run("generate")).toBe(1);
        expect(project.output()).toMatch(error);
        expect(await project.migrations()).toHaveLength(1);
      } finally {
        await project.remove();
      }
    },
  );

  it.each([
    ["direction", "a DESC", "a DESC"],
    ["null order", "a NULLS FIRST", "a NULLS FIRST"],
    ["operator class", "a text_pattern_ops", "a text_pattern_ops"],
    ["collation", 'a COLLATE "C"', 'a COLLATE "C"'],
    ["all of an expression", 'lower(a) COLLATE "C" text_pattern_ops DESC', null],
    ["direction after a comma in an expression", "coalesce(a, ', DESC') DESC", null],
  ])("compares the %s of an index", async (_name, inHistory, declared) => {
    const expression = declared ?? inHistory;
    const project = await historyProject(
      `CREATE TABLE t (id integer PRIMARY KEY, a text); CREATE INDEX i ON t (${inHistory}, id)`,
    );
    const declare = (first: string) =>
      project.declare(
        `import { index } from "../../src/index.ts";
const t = table("t", { id: integer().primaryKey(), a: text() }, { constraints: [index([${JSON.stringify(first)}, "id"], { name: "i" })] });`,
        "t",
      );
    try {
      await declare(expression);
      expect(await project.run("generate"), project.output()).toBe(0);
      expect(await project.migrations()).toHaveLength(1);
      await declare(expression.startsWith("a ") ? "a" : "lower(a)");
      expect(await project.run("generate")).toBe(1);
      expect(project.output()).toContain("Changing constraints or indexes on t");
    } finally {
      await project.remove();
    }
  });

  // A definition cannot declare the column's collation, only what an index key says.
  it.each([
    ["a", "a", 'a COLLATE "POSIX"'],
    ["a", 'a COLLATE "C"', 'a COLLATE "default"'],
    ['a COLLATE "C"', "a", 'a COLLATE "POSIX"'],
    ['a COLLATE "C"', 'a COLLATE "C"', 'a COLLATE "default"'],
    ['a COLLATE "default"', 'a COLLATE "default"', "a"],
    ['a COLLATE "POSIX" DESC', 'a COLLATE "POSIX" DESC', "a DESC"],
    ["lower(a)", "lower(a)", 'lower(a) COLLATE "POSIX"'],
    ["lower(a)", 'lower(a) COLLATE "C"', 'lower(a) COLLATE "default"'],
    ['lower(a) COLLATE "default"', 'lower(a) COLLATE "default"', "lower(a)"],
  ])(
    "matches the index key %s of a column with its own collation by %s",
    async (inHistory, matching, differing) => {
      const project = await historyProject(
        `CREATE TABLE t (id integer PRIMARY KEY, a text COLLATE "C"); CREATE INDEX i ON t (${inHistory})`,
      );
      const declare = (key: string) =>
        project.declare(
          `import { index } from "../../src/index.ts";
const t = table("t", { id: integer().primaryKey(), a: text() }, { constraints: [index([${JSON.stringify(key)}], { name: "i" })] });`,
          "t",
        );
      try {
        await declare(matching);
        expect(await project.run("generate"), project.output()).toBe(0);
        expect(await project.run("validate"), project.output()).toBe(0);
        expect(await project.migrations()).toHaveLength(1);
        await declare(differing);
        for (const command of ["generate", "validate"] as const) {
          expect(await project.run(command)).toBe(1);
          // The report names the index and which side has which key.
          expect(project.output()).toMatch(/"name":"i"[^}]*\} only in the migrations/);
          expect(project.output()).toMatch(/"name":"i"[^}]*\} only in the definition/);
        }
      } finally {
        await project.remove();
      }
    },
  );

  it("matches an index key of a renamed column with its own collation", async () => {
    const project = await historyProject(
      'CREATE TABLE t (id integer PRIMARY KEY, a text COLLATE "C"); CREATE INDEX i ON t (a)',
    );
    try {
      await project.declare(
        `import { index } from "../../src/index.ts";
const t = table("t", { id: integer().primaryKey(), b: text().renamedFrom("a") }, { constraints: [index(['b COLLATE "C"'], { name: "i" })] });`,
        "t",
      );
      expect(await project.run("generate"), project.output()).toBe(0);
      expect((await project.migrations()).at(-1)).toContain('RENAME COLUMN "a" TO "b"');
    } finally {
      await project.remove();
    }
  });

  it("tells what a type change of a column with its own collation would affect", async () => {
    const project = await historyProject(
      'CREATE TABLE t (id integer PRIMARY KEY, a text COLLATE "C")',
    );
    try {
      await project.declare(
        `const t = table("t", { id: integer().primaryKey(), a: integer().convertUsing("a::integer") });`,
        "t",
      );
      expect(await project.run("generate")).toBe(1);
      expect(project.output()).toMatch(/t\.a would affect.*COLLATE "C"/);
    } finally {
      await project.remove();
    }
  });

  it("changes an index by hand in the order its errors give", async () => {
    // What earlier releases generated for `index(["a DESC"])`.
    const project = await historyProject(
      'CREATE TABLE t (id integer PRIMARY KEY, a text); CREATE INDEX "i" ON t (a)',
    );
    const declare = (key: string) =>
      project.declare(
        `import { index } from "../../src/index.ts";
const t = table("t", { id: integer().primaryKey(), a: text() }, { constraints: [index([${JSON.stringify(key)}], { name: "i" })] });`,
        "t",
      );
    const order = /migration create.*still matches.*generate/;
    try {
      await declare("a DESC");
      expect(await project.run("generate")).toBe(1);
      expect(project.output()).toMatch(order);
      expect(await project.run("migration create")).toBe(1);
      expect(project.output()).toMatch(order);
      expect(await project.migrations()).toHaveLength(1);

      await declare("a");
      expect(await project.run("migration create"), project.output()).toBe(0);
      await project.writeSql('DROP INDEX "i"; CREATE INDEX "i" ON "t" (a DESC);');
      await declare("a DESC");
      expect(await project.run("generate"), project.output()).toBe(0);
      expect(await project.run("validate"), project.output()).toBe(0);
      expect(await project.migrations()).toHaveLength(2);
    } finally {
      await project.remove();
    }
  });

  it.each([
    [
      "an extension's type",
      "CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public",
      "public.citext",
    ],
    ["a domain", "CREATE DOMAIN public.label AS text", "public.label"],
    ["a domain in capitals", "CREATE DOMAIN label AS text", "PUBLIC.Label"],
  ])(
    "matches the default collation of an index key on %s declared with its schema",
    async (_name, create, type) => {
      const column = type.toLowerCase();
      const project = await historyProject(
        `${create}; CREATE TABLE t (id integer PRIMARY KEY, a ${column} COLLATE "C"); CREATE INDEX i ON t (a COLLATE "default" DESC)`,
      );
      try {
        await project.declare(
          `import { index } from "../../src/index.ts";
import { postgresType } from "../../src/postgres.ts";
const t = table("t", { id: integer().primaryKey(), a: postgresType(${JSON.stringify(type)}) }, { constraints: [index(['a COLLATE "default" DESC'], { name: "i" })] });`,
          "t",
        );
        expect(await project.run("generate"), project.output()).toBe(0);
        expect(await project.migrations()).toHaveLength(1);
      } finally {
        await project.remove();
      }
    },
  );

  it("writes the direction and collation of a new table's index", async () => {
    const project = await historyProject("CREATE TABLE unrelated (id integer PRIMARY KEY)");
    try {
      await project.declare(
        `import { index } from "../../src/index.ts";
const unrelated = table("unrelated", { id: integer().primaryKey() });
const t = table("t", { id: integer().primaryKey(), a: text() }, { constraints: [index(['a COLLATE "C" DESC'], { name: "i" })] });`,
        "unrelated, t",
      );
      expect(await project.run("generate"), project.output()).toBe(0);
      expect((await project.migrations()).at(-1)).toMatch(/a COLLATE "C" DESC/);
    } finally {
      await project.remove();
    }
  });

  it("keeps a foreign key to a partitioned table that the definition leaves out", async () => {
    const project = await historyProject(`
      CREATE TABLE e (id integer PRIMARY KEY) PARTITION BY RANGE (id);
      CREATE TABLE t (id integer PRIMARY KEY, y integer REFERENCES e ON DELETE CASCADE)`);
    const declare = (extra: string) =>
      project.declare(
        `const t = table("t", { id: integer().primaryKey(), y: integer()${extra} });`,
        "t",
      );
    try {
      await declare("");
      expect(await project.run("generate"), project.output()).toBe(0);
      expect(project.output()).toContain("default: unchanged");
      expect(await project.run("validate"), project.output()).toBe(0);
      await declare(", body: text()");
      expect(await project.run("generate"), project.output()).toBe(0);
      expect((await project.migrations()).at(-1)!).not.toMatch(/DROP|REFERENCES/);
      expect(await project.run("validate"), project.output()).toBe(0);
    } finally {
      await project.remove();
    }
  }, 30_000);

  it("stops before dropping a table that has them or that they reference", async () => {
    const project = await historyProject(featureHistory);
    try {
      await project.declare(
        'const posts = table("posts", { id: integer().primaryKey(), userId: integer().name("user_id"), title: text() });',
        "posts",
      );
      expect(await project.run("generate")).toBe(1);
      expect(project.output()).toMatch(/users.*by hand|posts_author.*by hand/);
      expect(await project.migrations()).toHaveLength(1);
    } finally {
      await project.remove();
    }
  });

  it("leaves relations it cannot declare alone until a change touches them", async () => {
    const project = await historyProject(`
      CREATE TABLE notes (id integer);
      CREATE TABLE events (id integer) PARTITION BY RANGE (id);
      CREATE TABLE events_low PARTITION OF events FOR VALUES FROM (0) TO (10);
      CREATE MATERIALIZED VIEW totals AS SELECT count(*) AS total FROM notes;
      CREATE TABLE base (id integer);
      CREATE TABLE derived () INHERITS (base);
      CREATE VIEW guarded WITH (security_barrier = true) AS SELECT id FROM notes`);
    const inherited = `const base = table("base", { id: integer() });
const derived = table("derived", { id: integer() });`;
    const guarded = 'const guarded = view("guarded", "SELECT id FROM notes");';
    const notes = 'const notes = table("notes", { id: integer(), body: text() });';
    try {
      await project.declare(
        `${notes}\n${inherited}\n${guarded}`,
        "notes, base, derived",
        "guarded",
      );
      expect(await project.run("generate"), project.output()).toBe(0);
      expect((await project.migrations()).at(-1)!).toContain('ADD COLUMN "body"');
      expect(await project.run("validate"), project.output()).toBe(0);

      for (const [body, tables, views, error] of [
        [
          `${notes}\n${inherited.replace('"base", { id: integer()', '"base", { id: integer(), extra: text()')}\n${guarded}`,
          "notes, base, derived",
          "guarded",
          /base.*INHERITANCE/,
        ],
        [
          `${notes}\n${inherited}\n${guarded}\nconst events = table("events", { id: integer(), extra: text() });`,
          "notes, base, derived, events",
          "guarded",
          /events.*PARTITIONED/,
        ],
        [
          `${notes}\n${inherited}\n${guarded}\nconst totals = table("totals", { total: integer() });`,
          "notes, base, derived, totals",
          "guarded",
          /totals.*materialized view/i,
        ],
        [
          `${notes}\n${inherited}\n${guarded.replace("SELECT id", "SELECT id, body")}`,
          "notes, base, derived",
          "guarded",
          /guarded.*security_barrier/,
        ],
      ] as const) {
        await project.declare(body, tables, views);
        expect(await project.run("generate")).toBe(1);
        expect(project.output()).toMatch(error);
        expect(await project.migrations()).toHaveLength(2);
      }
    } finally {
      await project.remove();
    }
  }, 60_000);
});
