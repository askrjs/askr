import { Pool } from "pg";
import { postgres } from "../../src/postgres";

const databaseUrl = process.env.ASKR_ORM_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("ASKR_ORM_TEST_DATABASE_URL is required.");

const adapter = await postgres({ url: databaseUrl }).open();
const killer = new Pool({ connectionString: databaseUrl });
const backend = async () =>
  (await adapter.execute<{ pid: number }>({ text: "SELECT pg_backend_pid() AS pid", values: [] }))
    .rows[0]!.pid;

try {
  const idle = await backend();
  await killer.query("SELECT pg_terminate_backend($1)", [idle]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const replacement = await backend();
  process.stdout.write(`survived:${replacement !== idle}\n`);
} finally {
  await killer.end();
  await adapter.close?.();
}
