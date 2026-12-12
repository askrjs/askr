import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Keep the strict physical-install probe identical in both environments.
// Workspace links need a separate consumer that installs the built tarballs.
const suite = fileURLToPath(new URL("../../../tests/workspace.test.mjs", import.meta.url));
if (existsSync(suite)) {
  execFileSync(process.execPath, ["--test", "--test-name-pattern=provider example", suite], {
    stdio: "inherit",
  });
} else {
  await import("./installed-surface.mjs");
}
