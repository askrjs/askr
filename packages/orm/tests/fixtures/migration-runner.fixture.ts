/** A migration runner in a process of its own, for a test to kill. */
import { createMigrationsApi, type MigrationManifest } from "../../src/migrations.ts";
import { postgres } from "../../src/postgres.ts";

const [url, manifest, mode] = process.argv.slice(2) as [string, string, "hold" | "apply"];
const adapter = await postgres({ url }).open();
if (mode === "hold") {
  await adapter.migrationLock!(async () => {
    process.stdout.write("ready\n");
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  });
} else {
  await createMigrationsApi(adapter, JSON.parse(manifest) as MigrationManifest).apply({
    onEvent: (event) => {
      if (event.type === "started") process.stdout.write("ready\n");
    },
  });
}
await adapter.close?.();
