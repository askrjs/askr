/**
 * Aborts a stream, queries and leaves the loop at once. Run in a process of its own: a failure
 * here starves the event loop, so no timer in the same process could report it.
 */
import { postgres } from "../../src/postgres";

const url = process.env.ASKR_ORM_TEST_DATABASE_URL!;
const adapter = await postgres({ url, shadowUrl: `${url}_shadow` }).open();
const query = { text: "SELECT n FROM generate_series(1, 10000) AS n", values: [] };

await adapter.transaction(async (transaction) => {
  const controller = new AbortController();
  let pending: Promise<unknown> | undefined;
  for await (const _ of transaction.stream!(query, { signal: controller.signal })) {
    controller.abort(new Error("stop"));
    pending = transaction.execute({ text: "SELECT 1", values: [] }).catch(() => undefined);
    break;
  }
  await pending;
});
await adapter.close!();
process.stdout.write("finished");
