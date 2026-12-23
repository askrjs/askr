/** An application in another process that holds SQLite's write lock for a moment. */
import { DatabaseSync } from "node:sqlite";

const database = new DatabaseSync(process.argv[2]!);
database.exec("BEGIN IMMEDIATE; UPDATE counter SET n = n + 1");
process.send!({ type: "writing" });
setTimeout(() => {
  database.exec("COMMIT");
  database.close();
  process.disconnect();
}, 700);
