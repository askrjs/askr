import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { postgres } from "../src/postgres";
import {
  describeDatabases,
  pause,
  settlesWithin,
  type TestDatabase,
} from "./fixtures/databases.fixture";

/** To try more than the suite does, set seeds as `from-to` and a longer run per seed. */
const [from = 1, to = from] = (process.env.ASKR_ORM_TEST_SEEDS ?? "20261223")
  .split("-")
  .map(Number);
const seeds = Array.from({ length: to - from + 1 }, (_, index) => from + index);
const sequences = Number(process.env.ASKR_ORM_TEST_SEQUENCES ?? 60);
/**
 * Long enough for a loaded machine. A timeout with the same operations pending under a longer
 * deadline is a hang; one that goes away was only slow.
 */
const deadline = 15_000;

/** The failures a sequence may provoke. Anything else, a protocol error included, is a bug. */
const expected =
  /stop|callback fails|timed out|transaction has ended|current transaction is aborted|terminat|not queryable|ECONNRESET|EPIPE|connection/i;

const statement = (text: string) => ({ text, values: [] as unknown[] });

function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit: number) => Math.floor(next() * limit);
  return {
    below,
    chance: (probability: number) => next() < probability,
    pick: <T>(values: readonly T[]): T | undefined => values[below(values.length)],
  };
}

interface OpenStream {
  readonly rows: AsyncIterator<unknown>;
  readonly controller: AbortController;
}

describeDatabases("random transaction use", [], (open) => {
  let database: TestDatabase;
  let other: DatabaseAdapter | undefined;

  beforeEach(async () => {
    database = await open({ max: 1 });
    const url = process.env.ASKR_ORM_TEST_DATABASE_URL;
    other =
      database.dialect === "postgres"
        ? await postgres({ url: url!, shadowUrl: `${url}_shadow` }).open()
        : undefined;
  });
  afterEach(async () => {
    await other?.close?.();
    await database.close();
  });

  it.each(seeds)(
    "should settle every operation and stay usable with seed %i",
    async (seed) => {
      const random = generator(seed);
      const postgresql = database.dialect === "postgres";
      const trace: string[] = [];
      const unexpected: string[] = [];
      const unhandled: unknown[] = [];
      const pendingOperations = new Set<{ readonly name: string }>();
      const watch = <T>(name: string, work: Promise<T>): Promise<T> => {
        const operation = { name };
        pendingOperations.add(operation);
        return work.finally(() => pendingOperations.delete(operation));
      };
      const record = (error: unknown) => unhandled.push(error);
      process.on("unhandledRejection", record);

      const tolerate = (work: Promise<unknown>) =>
        work.catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          if (!expected.test(message)) unexpected.push(`${message}\n${trace.join(" ")}`);
        });

      const select = () => {
        const count = 1 + random.below(350);
        if (!postgresql)
          return statement(
            `WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < ${count}) SELECT n FROM s`,
          );
        const slow = random.chance(0.15) ? ", pg_sleep(0.0002)" : "";
        return statement(`SELECT n${slow} FROM generate_series(1, ${count}) AS n`);
      };

      /** A few operations on one level. Some are left running; the result waits for them. */
      async function sequence(
        adapter: DatabaseAdapter,
        streams: OpenStream[],
        lose: (() => Promise<unknown>) | undefined,
        depth: number,
      ): Promise<void> {
        const pending: Promise<unknown>[] = [];
        const run = async (name: string, work: () => Promise<unknown>) => {
          trace.push(name);
          const settled = tolerate(watch(`${name} (sequence ${done - 1}, depth ${depth})`, work()));
          pending.push(settled);
          if (random.chance(0.6)) await settled;
          else if (random.chance(0.5)) await new Promise((resolve) => setImmediate(resolve));
        };
        const start = () => {
          const controller = new AbortController();
          const rows = adapter.stream!(select(), { signal: controller.signal });
          const stream = { rows: rows[Symbol.asyncIterator](), controller };
          streams.push(stream);
          return stream;
        };
        for (let step = 2 + random.below(6); step > 0; step -= 1) {
          const choice = random.below(100);
          const stream = random.pick(streams);
          if (choice < 20) await run("query", () => adapter.execute(statement("SELECT 1")));
          else if (choice < 34) await run("start", () => start().rows.next());
          else if (choice < 50 && stream) await run("next", () => stream.rows.next());
          else if (choice < 58 && stream) await run("break", () => stream.rows.return!());
          else if (choice < 66 && stream) {
            trace.push("abort");
            stream.controller.abort(new Error("stop"));
          } else if (choice < 70)
            await run("loop", async () => {
              let rows = 0;
              for await (const _ of adapter.stream!(select())) {
                if (rows === 0 || random.chance(0.02)) await adapter.execute(statement("SELECT 1"));
                rows += 1;
                if (random.chance(0.01)) break;
              }
            });
          else if (choice < 88 && depth < 2) {
            const fails = random.chance(0.3);
            const controller = new AbortController();
            await run(`nested(${fails ? "fails" : "ok"})[`, () =>
              adapter.transaction(
                async (nested) => {
                  await sequence(nested, streams, lose, depth + 1);
                  trace.push("]");
                  if (fails) throw new Error("callback fails");
                },
                { signal: controller.signal },
              ),
            );
            if (random.chance(0.15)) controller.abort(new Error("stop"));
          } else if (choice < 93 && depth < 2)
            await run("abandon", () =>
              adapter.transaction(async (outer) => {
                await Promise.race([
                  outer.transaction(async (inner) => {
                    await inner.execute(statement("SELECT 1"));
                    await pause(random.below(8));
                    await inner.execute(statement("SELECT 1"));
                    for await (const _ of inner.stream!(select())) await pause(1);
                  }),
                  pause(random.below(6)).then(() => Promise.reject(new Error("timed out"))),
                ]);
              }),
            );
          else if (choice < 95 && lose) await run("lose", lose);
          else
            await run("statements", () =>
              Promise.all([1, 2].map(() => adapter.execute(statement("SELECT 1")))),
            );
        }
        await Promise.all(pending);
      }

      let done = 0;
      try {
        while (done < sequences) {
          const streams: OpenStream[] = [];
          trace.length = 0;
          const rootStream =
            postgresql && random.chance(0.1)
              ? database.adapter.stream!(select())[Symbol.asyncIterator]()
              : undefined;
          if (rootStream)
            await settlesWithin(
              watch("root stream first read", tolerate(rootStream.next())),
              deadline,
            );
          const reject = random.chance(0.3);
          const transaction = database.adapter.transaction(async (tx) => {
            let lose: (() => Promise<unknown>) | undefined;
            if (other) {
              const result = await tx.execute<{ pid: number }>(
                statement("SELECT pg_backend_pid() AS pid"),
              );
              const { pid } = result.rows[0]!;
              lose = () =>
                other!.execute({ text: "SELECT pg_terminate_backend($1)", values: [pid] });
            }
            for (let count = 1 + random.below(6); count > 0 && done < sequences; count -= 1) {
              trace.push(`\n#${done}`);
              done += 1;
              await settlesWithin(watch("sequence", sequence(tx, streams, lose, 0)), deadline);
            }
            if (reject) throw new Error("callback fails");
          });
          await settlesWithin(watch("transaction", tolerate(transaction)), deadline);
          // Iterators outlive their transaction; each must still finish.
          for (const stream of streams)
            await settlesWithin(watch("stream return", tolerate(stream.rows.return!())), deadline);
          if (rootStream)
            await settlesWithin(
              watch("root stream return", tolerate(rootStream.return!())),
              deadline,
            );
          await settlesWithin(
            watch("pool query afterwards", database.adapter.execute(statement("SELECT 1"))),
            deadline,
          );
          if (other) {
            const open = await other.execute({
              text: "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND state LIKE 'idle in%'",
              values: [database.application],
            });
            expect(open.rows, trace.join(" ")).toEqual([]);
          }
          expect(unexpected).toEqual([]);
        }
        await pause(20);
        expect(unhandled).toEqual([]);
      } catch (error) {
        const pending = [...pendingOperations].map(({ name }) => name).join(", ") || "none";
        throw new Error(
          `seed ${seed}: ${String(error)}\nStill pending: ${pending}\n${trace.join(" ")}`,
          { cause: error },
        );
      } finally {
        process.off("unhandledRejection", record);
      }
    },
    60_000,
  );
});
