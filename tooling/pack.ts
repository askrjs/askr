type PackRecord = { name?: string; filename: string; files: Array<{ path: string }> };

/** Normalize the array and name-keyed object shapes used by npm pack --json. */
export function readPackRecord(result: unknown): PackRecord {
  if (typeof result === "string") {
    try {
      result = JSON.parse(result);
    } catch (cause) {
      throw new Error("npm pack --json returned invalid JSON.", { cause });
    }
  }
  const records = Array.isArray(result)
    ? result
    : result !== null && typeof result === "object"
      ? Object.values(result)
      : [];

  if (records.length !== 1)
    throw new Error(`npm pack --json: Expected one packed artifact, received ${records.length}.`);

  const record = records[0];
  if (
    record === null ||
    typeof record !== "object" ||
    typeof record.filename !== "string" ||
    !Array.isArray(record.files) ||
    !record.files.every(
      (file: { path?: unknown }) =>
        file !== null && typeof file === "object" && typeof file.path === "string",
    )
  ) {
    throw new Error("npm pack --json returned an invalid artifact record.");
  }

  return record;
}
