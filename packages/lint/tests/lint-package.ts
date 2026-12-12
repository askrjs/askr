import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publint } from "publint";
import { formatMessage } from "publint/utils";

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run the package lint check through npm.");

const directory = mkdtempSync(join(tmpdir(), "askr-lint-pack-"));
try {
  const output = execFileSync(
    process.execPath,
    [npmCli, "pack", "--ignore-scripts", "--json", "--pack-destination", directory],
    { encoding: "utf8" },
  );
  const packed = JSON.parse(output);
  const [{ filename }] = Array.isArray(packed) ? packed : Object.values(packed);
  const tarball = new Uint8Array(readFileSync(join(directory, filename))).buffer;
  const { messages, pkg } = await publint({ pack: { tarball }, strict: true });

  for (const message of messages) {
    console.error(formatMessage(message, pkg));
    if (message.type === "error") process.exitCode = 1;
  }
  if (messages.length === 0) console.log("Package archive passed publint.");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
