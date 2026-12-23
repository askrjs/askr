// A pipe is written asynchronously on Linux and macOS, so `process.exit` drops
// whatever its reader has not taken yet. Exiting still has to be explicit:
// commands load project code, which may leave handles open.

function flush(stream: NodeJS.WriteStream): Promise<void> {
  // Writes complete in order, so this callback runs after all earlier output, or
  // with an error when the reader has gone away.
  return new Promise((resolve) => stream.write("", () => resolve()));
}

/** Runs a command and exits with its code once its output has been written. */
export async function runAndExit(command: () => Promise<number>): Promise<void> {
  // A reader that stops early (`| head`) must not turn into a crash.
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  const code = await command().catch((error: unknown) => {
    console.error(error);
    return 1;
  });
  await Promise.all([flush(process.stdout), flush(process.stderr)]);
  process.exit(code);
}
