/** The database CLI in a process of its own, for a test to interrupt. */
import { runDatabaseCli } from "../../src/tooling-impl.ts";

process.exitCode = await runDatabaseCli(process.argv.slice(2));
