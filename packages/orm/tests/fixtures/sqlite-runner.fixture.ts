/**
 * A SQLite migration runner in a process of its own. For each `open` message it opens the
 * database, and on `apply` it applies and reports what happened.
 */
import type { DatabaseAdapter } from "../../src/adapter.ts";
import { createMigrationsApi, type MigrationManifest } from "../../src/migrations.ts";
import { sqlite } from "../../src/sqlite.ts";

type Message =
  | { readonly type: "open"; readonly file: string; readonly manifest: MigrationManifest }
  | { readonly type: "apply" };

let adapter: DatabaseAdapter;
let manifest: MigrationManifest;

process.on("message", async (message: Message) => {
  if (message.type === "open") {
    adapter = await sqlite({ filename: message.file }).open();
    manifest = message.manifest;
    process.send!({ type: "open" });
    return;
  }
  try {
    const result = await createMigrationsApi(adapter, manifest).apply({
      onEvent: (event) => {
        if (event.type === "started") process.send!({ type: "started" });
      },
    });
    process.send!({ type: "done", applied: result.applied });
  } catch (error) {
    process.send!({ type: "done", error: (error as Error).message });
  }
  await adapter.close?.();
});
process.send!({ type: "ready" });
