import { createDatabaseClient } from "../src/client";
import { describe, expect, it } from "vite-plus/test";
import type {
  DatabaseAdapter,
  ExecutionResult,
  QueryOptions,
  TransactionOptions,
} from "../src/adapter";
import { columnRef, eq, table, text, uuid } from "../src/index";
import type { SqlQuery } from "../src/sql";

class RecordingAdapter implements DatabaseAdapter {
  readonly queries: SqlQuery[] = [];
  transactions = 0;
  rows: Record<string, unknown>[] = [];

  async execute<Row = Record<string, unknown>>(
    query: SqlQuery,
    _options?: QueryOptions,
  ): Promise<ExecutionResult<Row>> {
    this.queries.push(query);
    return { rows: this.rows as Row[], rowCount: this.rows.length || 1 };
  }

  async transaction<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    _options?: TransactionOptions,
  ): Promise<T> {
    this.transactions += 1;
    return callback(this);
  }
}

const groups = table("groups", {
  id: uuid().primaryKey(),
  name: text().notNull(),
});
const users = table("users", {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull(),
  groupId: uuid().notNull(),
});

const wideColumns = Object.fromEntries(
  Array.from({ length: 70 }, (_, index) => [
    `value${index}`,
    index === 0 ? text().primaryKey() : text().notNull(),
  ]),
);
const wide = table("wide", wideColumns);

function wideRows(prefix: string): Record<string, string>[] {
  return Array.from({ length: 1000 }, (_, row) =>
    Object.fromEntries(
      Array.from({ length: 70 }, (_, column) => [`value${column}`, `${prefix}-${row}-${column}`]),
    ),
  );
}

function heterogeneousRows() {
  return {
    heterogeneous: table("heterogeneous", {
      id: uuid().primaryKey(),
      first: text(),
      second: text(),
    }),
    inputs: [
      { id: "1", first: "one" },
      { id: "2", first: "two", second: "two" },
      { id: "3", second: "three" },
    ],
  };
}

describe("database client", () => {
  it("should use status-first CRUD and explicit returning", async () => {
    const adapter = new RecordingAdapter();
    const db = createDatabaseClient({ users, groups }, adapter);
    expect(await db.users.insert({ email: "a@example.com", groupId: "g" })).toEqual({
      rowsAffected: 1,
    });
    expect(adapter.queries[0]).toEqual({
      text: 'INSERT INTO "public"."users" ("email", "group_id") VALUES ($1, $2)',
      values: ["a@example.com", "g"],
    });

    adapter.rows = [{ id: "u", email: "a@example.com", group_id: "g" }];
    await expect(
      db.users.insert({ email: "a@example.com", groupId: "g" }, { returning: "row" }),
    ).resolves.toEqual({ id: "u", email: "a@example.com", groupId: "g" });
  });

  it("should not create implicit transactions for bulk writes", async () => {
    const adapter = new RecordingAdapter();
    adapter.rows = [{ id: "u", email: "a@example.com", group_id: "g" }];
    const db = createDatabaseClient({ users }, adapter);
    await db.users.insertMany([
      { email: "one@example.com", groupId: "g" },
      { email: "two@example.com", groupId: "g" },
    ]);
    expect(adapter.transactions).toBe(0);

    await db.transaction(async (transaction) =>
      transaction.users.insert({ email: "three@example.com", groupId: "g" }),
    );
    expect(adapter.transactions).toBe(1);
  });

  it("should keep insertMany and upsertMany chunks within the PostgreSQL parameter limit", async () => {
    const adapter = new RecordingAdapter();
    const db = createDatabaseClient({ wide }, adapter);

    await db.wide.insertMany(wideRows("insert"));
    await db.wide.upsertMany(wideRows("upsert"));

    expect(adapter.queries).toHaveLength(4);
    expect(adapter.queries.every((query) => query.values.length <= 65_535)).toBe(true);
    expect(adapter.queries.map((query) => query.values.length)).toEqual([
      65_520, 4480, 65_520, 4480,
    ]);
  });

  it("should use one column set across heterogeneous insertMany chunks", async () => {
    const { heterogeneous, inputs } = heterogeneousRows();
    const adapter = new RecordingAdapter();
    const db = createDatabaseClient({ heterogeneous }, adapter);
    await db.heterogeneous.insertMany(inputs, { chunkSize: 1 });
    await db.heterogeneous.insertMany(inputs, { chunkSize: inputs.length });

    expect(adapter.queries).toHaveLength(4);
    for (const query of adapter.queries) {
      expect(query.text.match(/\([^)]*\)/)?.[0]).toBe('("id", "first", "second")');
    }
    expect(adapter.transactions).toBe(0);
  });

  it("should only update the columns each upsertMany row provides", async () => {
    const { heterogeneous, inputs } = heterogeneousRows();
    const adapter = new RecordingAdapter();
    const db = createDatabaseClient({ heterogeneous }, adapter);
    await db.heterogeneous.upsertMany([...inputs, { id: "4", second: "four" }]);

    const table = '"public"."heterogeneous"';
    expect(adapter.queries).toEqual([
      {
        text: `INSERT INTO ${table} ("id", "first") VALUES ($1, $2) ON CONFLICT ("id") DO UPDATE SET "first" = EXCLUDED."first"`,
        values: ["1", "one"],
      },
      {
        text: `INSERT INTO ${table} ("id", "first", "second") VALUES ($1, $2, $3) ON CONFLICT ("id") DO UPDATE SET "first" = EXCLUDED."first", "second" = EXCLUDED."second"`,
        values: ["2", "two", "two"],
      },
      {
        text: `INSERT INTO ${table} ("id", "second") VALUES ($1, $2), ($3, $4) ON CONFLICT ("id") DO UPDATE SET "second" = EXCLUDED."second"`,
        values: ["3", "three", "4", "four"],
      },
    ]);
    expect(adapter.transactions).toBe(1);

    await db.transaction((transaction) => transaction.heterogeneous.upsertMany(inputs));
    expect(adapter.transactions).toBe(2);
  });

  it("should reject a sort direction other than asc or desc", () => {
    const db = createDatabaseClient({ users }, new RecordingAdapter());
    const sorted = (direction: unknown) =>
      db.users.orderBy(({ users: columns }) => columns.email, direction as "asc").toSQL().text;
    expect(sorted(undefined)).toMatch(/ORDER BY "users"\."email" ASC$/);
    expect(sorted("desc")).toMatch(/ORDER BY "users"\."email" DESC$/);
    for (const direction of ["asc, 1", "ASC NULLS FIRST", "", null, ["asc"]])
      expect(() => sorted(direction)).toThrow(/"asc" or "desc"/);
  });

  it("should require explicit join projection and compile null-safe left joins", () => {
    const adapter = new RecordingAdapter();
    const db = createDatabaseClient({ users, groups }, adapter);
    const query = db.users
      .leftJoin(db.groups)
      .on(({ users: userColumns, groups: groupColumns }) =>
        eq(userColumns.groupId, groupColumns.id),
      )
      .select(({ users: userColumns, groups: groupColumns }) => ({
        email: userColumns.email,
        groupName: groupColumns.name,
      }))
      .where(({ users: userColumns }) => eq(userColumns.email, "a@example.com"));
    expect(query.toSQL()).toEqual({
      text: 'SELECT "users"."email" AS "email", "groups"."name" AS "groupName" FROM "public"."users" AS "users" LEFT JOIN "public"."groups" AS "groups" ON "users"."group_id" = "groups"."id" WHERE ("users"."email" = $1)',
      values: ["a@example.com"],
    });
  });

  it("should reject self-joins without aliases", () => {
    const db = createDatabaseClient({ users }, new RecordingAdapter());
    expect(() => db.users.join(db.users)).toThrow(/self-joins require an explicit alias/);
    expect(() => db.users.join(db.users, { as: "otherUsers" })).not.toThrow();
  });

  it("should keep telemetry observational and validate bulk options", async () => {
    const adapter = new RecordingAdapter();
    const db = createDatabaseClient({ users }, adapter, undefined, {
      telemetry: {
        onEvent: () => {
          throw new Error("sink failed");
        },
      },
    });
    await expect(db.users.insert({ email: "a@example.com", groupId: "g" })).resolves.toEqual({
      rowsAffected: 1,
    });
    await expect(
      db.users.upsertMany([{ email: "a@example.com", groupId: "g" }], { chunkSize: 0 }),
    ).rejects.toThrow("Invalid chunkSize");
    await expect(db.users.insertMany([], { returning: "row" } as never)).rejects.toThrow(
      /returning/,
    );
  });

  it("should expose the complete immutable read surface from a table", async () => {
    const adapter = new RecordingAdapter();
    adapter.rows = [{ id: "u", email: "a@example.com", group_id: "g" }];
    const db = createDatabaseClient({ users }, adapter);
    const query = db.users
      .distinct()
      .groupBy(({ users: columns }) => columns.email)
      .having(eq(columnRef("users", "email"), "a@example.com"))
      .where(({ users: columns }) => eq(columns.email, "a@example.com"))
      .orderBy(({ users: columns }) => columns.email)
      .limit(5)
      .offset(2);
    const originalSql = query.toSQL();
    const derived = query.where(({ users: columns }) => eq(columns.groupId, "g"));
    expect(query.toSQL()).toEqual(originalSql);
    expect(derived.toSQL().text).toContain("GROUP BY");
    expect(derived.toSQL().text).toContain("AND");
    expect(db.users.prepare("all-users").name).toBe("all-users");
    adapter.rows = [{ id: "original", email: "a@example.com", groupId: "g" }];
    await expect(query.execute()).resolves.toEqual([
      { id: "original", email: "a@example.com", groupId: "g" },
    ]);
    adapter.rows = [{ id: "derived", email: "a@example.com", groupId: "g" }];
    await expect(derived.execute()).resolves.toEqual([
      { id: "derived", email: "a@example.com", groupId: "g" },
    ]);
    expect(adapter.queries.slice(-2)).toEqual([originalSql, derived.toSQL()]);
  });

  it("should cover update, delete, upsert, and composite keys", async () => {
    const memberships = table("memberships", {
      userId: uuid().primaryKey(),
      groupId: uuid().primaryKey(),
      role: text().notNull(),
    });
    const adapter = new RecordingAdapter();
    const db = createDatabaseClient({ memberships }, adapter);
    await db.memberships.update({ userId: "u", groupId: "g" }, { role: "admin" });
    await db.memberships.delete({ userId: "u", groupId: "g" });
    await db.memberships.upsert({ userId: "u", groupId: "g", role: "admin" });
    expect(adapter.queries.map((query) => query.text).join("\n")).toContain(
      '"user_id" = $2 AND "group_id" = $3',
    );
    await expect(db.memberships.get("u" as never)).rejects.toThrow(/composite primary key/);
  });
});
