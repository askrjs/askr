import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { postgres } from "../src/postgres";
import type { DatabaseAdapter } from "../src/adapter";
import {
  describeDatabases,
  pause,
  settlesWithin,
  type TestDatabase,
} from "./fixtures/databases.fixture";

const url = process.env.ASKR_ORM_TEST_DATABASE_URL!;
const statement = (text: string) => ({ text, values: [] as unknown[] });
const one = statement("SELECT 1 AS one");
/** Rows that name the backend which serves them; `seconds` paces the server. */
const rows = (seconds = 0) =>
  statement(
    `SELECT pg_backend_pid() AS pid, pg_sleep(${seconds}) FROM generate_series(1, 2000) AS n`,
  );

describeDatabases("a lost connection", ["orm_lost_items"], (open) => {
  let database: TestDatabase;
  let other: DatabaseAdapter;

  beforeEach(async (context) => {
    database = await open({ max: 1 });
    if (database.dialect !== "postgres") context.skip();
    other = await postgres({ url, shadowUrl: `${url}_shadow` }).open();
  });
  afterEach(async () => {
    await other?.close?.();
    await database.close();
  });

  const terminate = async (pid: number) => {
    await other.execute({ text: "SELECT pg_terminate_backend($1)", values: [pid] });
    await pause(100);
  };
  const usable = async () => {
    const result = await settlesWithin(database.adapter.execute(one));
    expect(result.rows).toEqual([{ one: 1 }]);
  };

  async function openStream(adapter: DatabaseAdapter, seconds = 0) {
    const stream = adapter.stream!<{ pid: number }>(rows(seconds))[Symbol.asyncIterator]();
    const first = await stream.next();
    return { stream, pid: (first.value as { pid: number }).pid };
  }

  async function readToEnd(stream: AsyncIterator<unknown>) {
    while (!(await stream.next()).done);
  }

  it.each(["query", "nested transaction"])(
    "should reject a %s behind an open stream",
    async (operation) => {
      await settlesWithin(
        expect(
          database.adapter.transaction(async (tx) => {
            const { stream, pid } = await openStream(tx);
            await terminate(pid);
            const pending =
              operation === "query" ? tx.execute(one) : tx.transaction(async () => {});
            await expect(pending).rejects.toThrow(/terminat|connection|ECONNRESET/i);
            await expect(readToEnd(stream)).rejects.toThrow(/terminat|connection|ECONNRESET/i);
          }),
        ).rejects.toThrow(/terminat|connection|ECONNRESET/i),
      );
      await usable();
    },
  );

  it("should reject a query that is waiting for a stream to be buffered", async () => {
    await settlesWithin(
      expect(
        database.adapter.transaction(async (tx) => {
          const { stream, pid } = await openStream(tx, 0.01);
          const waiting = expect(tx.execute(one)).rejects.toThrow(
            /terminat|connection|ECONNRESET/i,
          );
          await terminate(pid);
          await waiting;
          await expect(readToEnd(stream)).rejects.toThrow(/terminat|connection|ECONNRESET/i);
        }),
      ).rejects.toThrow(),
    );
    await usable();
  });

  it("should reject every queued sibling transaction", async () => {
    await settlesWithin(
      expect(
        database.adapter.transaction(async (tx) => {
          const { pid } = await openStream(tx);
          await terminate(pid);
          const siblings = await Promise.allSettled([
            tx.transaction(async () => {}),
            tx.transaction(async () => {}),
            tx.transaction(async () => {}),
          ]);
          expect(siblings.map(({ status }) => status)).toEqual([
            "rejected",
            "rejected",
            "rejected",
          ]);
        }),
      ).rejects.toThrow(),
    );
    await usable();
  });

  it("should reject a commit that loses the connection", async () => {
    await database.adapter.executeScript!(`
      CREATE TABLE orm_lost_items (id text PRIMARY KEY);
      CREATE OR REPLACE FUNCTION orm_lost_slow() RETURNS trigger LANGUAGE plpgsql
        AS 'BEGIN PERFORM pg_sleep(10); RETURN NEW; END';
      CREATE CONSTRAINT TRIGGER orm_lost_commit AFTER INSERT ON orm_lost_items
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orm_lost_slow();
    `);
    let pid = 0;
    const committing = expect(
      database.adapter.transaction(async (tx) => {
        pid = (await tx.execute<{ pid: number }>(statement("SELECT pg_backend_pid() AS pid")))
          .rows[0]!.pid;
        await tx.execute(statement("INSERT INTO orm_lost_items VALUES ('a')"));
      }),
    ).rejects.toThrow(/terminat|connection|ECONNRESET/i);
    await pause(300);
    await terminate(pid);
    await settlesWithin(committing);
    await usable();
  });

  it("should free the pool when a root stream loses its connection", async () => {
    const { stream, pid } = await openStream(database.adapter);
    await terminate(pid);
    await usable();
    await settlesWithin(
      expect(readToEnd(stream)).rejects.toThrow(/terminat|connection|ECONNRESET/i),
    );
  });
});
