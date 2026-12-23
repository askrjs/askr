import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createMigrationsApi, type MigrationManifest } from "../src/migrations";
import { sqlite } from "../src/sqlite";

const manifest: MigrationManifest = {
  migrations: [
    {
      id: "00",
      parent: null,
      checksum: "t",
      sql: "CREATE TABLE IF NOT EXISTS t (id integer); INSERT INTO t VALUES (1)",
      transactional: true,
    },
  ],
};
const writable = process.getuid?.() !== 0 && process.platform !== "win32";

let directory: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  directory = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "askr-orm-name-")));
  process.chdir(directory);
  await fs.mkdir("d");
});
afterEach(async () => {
  process.chdir(previous);
  await fs.chmod(directory, 0o755);
  await fs.rm(directory, { recursive: true, force: true });
});

const files = async () =>
  (await fs.readdir(directory, { recursive: true })).filter((name) => name !== "d").sort();

async function migrate(filename: string) {
  const adapter = await sqlite({ filename }).open();
  try {
    return await createMigrationsApi(adapter, manifest).apply();
  } finally {
    await adapter.close?.();
  }
}

// Each name means to SQLite what it meant in 0.7.0, which passed it through unchanged.
describe("SQLite filenames", () => {
  it.each([
    [":memory:"],
    ["file::memory:"],
    ["file::memory:?cache=shared"],
    ["file:named?mode=memory&cache=shared"],
  ])("keeps %s in memory, with no file at all", async (filename) => {
    await expect(migrate(filename)).resolves.toEqual({ applied: ["00"] });
    expect(await files()).toEqual([]);
  });

  it.each([
    ["x.db", "x.db"],
    ["file:x.db", "x.db"],
    ["file:%78.db", "x.db"],
    ["d/a%20b.db", "d/a%20b.db"],
    ["file:d/a%20b.db", "d/a b.db"],
  ])("opens %s as the file %s and locks beside it", async (filename, file) => {
    await expect(migrate(filename)).resolves.toEqual({ applied: ["00"] });
    expect(await files()).toEqual([file, `${file}.migration-lock`].map(path.normalize));
  });

  it("opens an absolute file: URI", async () => {
    await migrate(`file://${directory}/x.db`);
    expect(await files()).toEqual(["x.db", "x.db.migration-lock"]);
  });

  it("honors mode=ro", async () => {
    await migrate("x.db");
    const adapter = await sqlite({ filename: `file:${directory}/x.db?mode=ro` }).open();
    try {
      await expect(
        adapter.execute({ text: "SELECT id FROM t", values: [] }),
      ).resolves.toMatchObject({ rows: [{ id: 1 }] });
      await expect(
        adapter.execute({ text: "INSERT INTO t VALUES (2)", values: [] }),
      ).rejects.toThrow(/readonly/);
      await expect(createMigrationsApi(adapter, manifest).apply()).resolves.toEqual({
        applied: [],
      });
    } finally {
      await adapter.close?.();
    }
  });

  it("does not accept an empty name or a URL object, as before", async () => {
    await expect(sqlite({ filename: "" }).open()).rejects.toThrow(/DATABASE_PATH/);
    const url = new URL(`file://${directory}/x.db`) as unknown as string;
    await expect(async () => sqlite({ filename: url }).open()).rejects.toThrow(TypeError);
  });

  it.runIf(process.platform !== "win32").each([["relative"], ["absolute"]])(
    "follows a symlink before the .. after it in a %s path",
    async (kind) => {
      await fs.mkdir("d/sub");
      await fs.symlink("d/sub", "ln");
      await migrate(kind === "relative" ? "ln/../p.db" : `${directory}/ln/../p.db`);
      expect((await fs.readdir("d")).sort()).toEqual(["p.db", "p.db.migration-lock", "sub"]);
    },
  );

  it("keeps a relative path on the file it first named", async () => {
    const driver = sqlite({ filename: "x.db" });
    await (await driver.open()).close?.();
    process.chdir(path.join(directory, "d"));
    await (await driver.open()).close?.();
    expect(await files()).toEqual(["x.db"]);
  });

  it.runIf(writable)("refuses a lock file it cannot write", async () => {
    await migrate("x.db");
    await fs.chmod("x.db.migration-lock", 0o444);
    const next: MigrationManifest = {
      migrations: [
        ...manifest.migrations,
        { id: "01", parent: "00", checksum: "u", sql: "SELECT 1", transactional: true },
      ],
    };
    const adapter = await sqlite({ filename: "x.db" }).open();
    try {
      await expect(createMigrationsApi(adapter, next).apply()).rejects.toThrow(
        /x\.db\.migration-lock is not writable.*(remove|writable)/,
      );
    } finally {
      await adapter.close?.();
    }
  });

  it.runIf(writable)("needs no writable directory when nothing is pending", async () => {
    await migrate("x.db");
    await fs.rm("x.db.migration-lock");
    await fs.chmod(directory, 0o555);
    await expect(migrate("x.db")).resolves.toEqual({ applied: [] });
  });

  it.runIf(writable)(
    "names the directory it cannot lock in when something is pending",
    async () => {
      await (await sqlite({ filename: "x.db" }).open()).close?.();
      await fs.chmod(directory, 0o555);
      await expect(migrate("x.db")).rejects.toThrow(`${directory} is not writable`);
    },
  );

  it.each([Number.NaN, -1, Number.POSITIVE_INFINITY])(
    "rejects a lock timeout of %s",
    async (lockTimeoutMs) => {
      const adapter = await sqlite({ filename: "x.db" }).open();
      try {
        await expect(
          createMigrationsApi(adapter, manifest).apply({ lockTimeoutMs }),
        ).rejects.toThrow(/lockTimeoutMs/);
        await expect(adapter.migrationLock!(async () => 1, { lockTimeoutMs })).rejects.toThrow(
          /lockTimeoutMs/,
        );
      } finally {
        await adapter.close?.();
      }
    },
  );
});
