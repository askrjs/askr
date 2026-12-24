import { Client } from "pg";

export const postgresUrl = process.env.ASKR_ORM_TEST_DATABASE_URL;

/**
 * Databases of one test file's own: migration ledgers, locks and shadow resets are shared by
 * everything that uses a database.
 */
export function scratchDatabases(label: string) {
  const at = (name: string) => {
    const url = new URL(postgresUrl ?? "postgres://unused");
    url.pathname = `/${name}`;
    return url.href;
  };
  const names = [
    `askr_orm_${label}_${process.pid}`,
    `askr_orm_${label}_shadow_${process.pid}`,
  ] as const;
  async function administer(sql: string) {
    const client = new Client({ connectionString: postgresUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  }
  const drop = async () => {
    for (const name of names) await administer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  };
  return {
    url: at(names[0]),
    shadowUrl: at(names[1]),
    /** Creates both databases empty. */
    async reset() {
      await drop();
      for (const name of names) await administer(`CREATE DATABASE ${name}`);
    },
    drop,
  };
}
