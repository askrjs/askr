import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe } from "vite-plus/test";
import type { DatabaseAdapter } from "../../src/adapter";
import { postgres } from "../../src/postgres";
import { sqlite } from "../../src/sqlite";

export interface TestDatabase {
  readonly dialect: "postgres" | "sqlite";
  readonly adapter: DatabaseAdapter;
  /** The `application_name` of this database's PostgreSQL connections. */
  readonly application?: string;
  close(): Promise<void>;
}

async function openSqlite(): Promise<TestDatabase> {
  const directory = await mkdtemp(path.join(tmpdir(), "askr-orm-"));
  const adapter = await sqlite({ filename: path.join(directory, "database.sqlite") }).open();
  return {
    dialect: "sqlite",
    adapter,
    async close() {
      await adapter.close?.();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** Opens PostgreSQL. A suite owns the tables it names, so parallel test files cannot collide. */
async function openPostgres(url: string, tables: string[], max: number): Promise<TestDatabase> {
  const application = `askr_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(url);
  target.searchParams.set("application_name", application);
  const driver = postgres({ url: target.href, shadowUrl: `${url}_shadow`, pool: { max } });
  const adapter = await driver.open();
  const drop = tables.map((name) => `DROP TABLE IF EXISTS "${name}" CASCADE`).join("; ");
  await adapter.executeScript!(drop);
  return {
    dialect: "postgres",
    adapter,
    application,
    async close() {
      const cleanup = await postgres({ url, shadowUrl: `${url}_shadow` }).open();
      try {
        // A test that failed by hanging still holds its connections and locks.
        await cleanup.execute({
          text: "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1",
          values: [application],
        });
        await cleanup.executeScript!(drop);
      } finally {
        await cleanup.close?.();
      }
      await Promise.race([adapter.close?.(), new Promise((resolve) => setTimeout(resolve, 500))]);
    },
  };
}

/** Runs `suite` for SQLite, and for PostgreSQL when an isolated test database is configured. */
export function describeDatabases(
  name: string,
  tables: string[],
  suite: (open: (options?: { max?: number }) => Promise<TestDatabase>) => void,
): void {
  describe(`${name} on SQLite`, () => suite(openSqlite));
  const url = process.env.ASKR_ORM_TEST_DATABASE_URL;
  (url ? describe : describe.skip)(`${name} on PostgreSQL`, () =>
    suite((options) => openPostgres(url!, tables, options?.max ?? 4)),
  );
}

/** Fails with a clear message, naming the deadline, instead of waiting for the test timeout. */
export async function settlesWithin<T>(pending: Promise<T>, milliseconds = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out after ${milliseconds} ms.`)),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const pause = (milliseconds = 30): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
