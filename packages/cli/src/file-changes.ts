import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { acquireFilesystemLock } from "./filesystem-lock";

export interface FileChange {
  readonly filePath: string;
  readonly content: string;
  /** Content observed while planning a shared-file edit; `null` means the file was absent. */
  readonly expectedContent?: string | null;
}

/** For each line of `next`, the line of `current` that it keeps, if any. */
function keptLines(current: readonly string[], next: readonly string[]): (number | undefined)[] {
  const kept: (number | undefined)[] = Array.from({ length: next.length });
  let start = 0;
  while (start < current.length && current[start] === next[start]) {
    kept[start] = start;
    start += 1;
  }
  let end = 0;
  while (
    end < Math.min(current.length, next.length) - start &&
    current[current.length - 1 - end] === next[next.length - 1 - end]
  ) {
    kept[next.length - 1 - end] = current.length - 1 - end;
    end += 1;
  }
  // The longest common subsequence of what differs between those two ends.
  const rows = current.length - start - end;
  const columns = next.length - start - end;
  const length = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      length[row][column] =
        current[start + row] === next[start + column]
          ? length[row + 1][column + 1] + 1
          : Math.max(length[row + 1][column], length[row][column + 1]);
    }
  }
  for (let row = 0, column = 0; row < rows && column < columns;) {
    if (current[start + row] === next[start + column]) {
      kept[start + column] = start + row;
      row += 1;
      column += 1;
    } else if (length[row + 1][column] >= length[row][column + 1]) row += 1;
    else column += 1;
  }
  return kept;
}

/**
 * `content` with the line endings of the file it replaces. A line that stays
 * keeps its own ending. A new one takes that of its neighbours, or the most
 * common one of the file where they differ.
 */
export function keepLineEndings(content: string, current: string | null): string {
  if (!current?.includes("\r\n")) return content;
  // Lines at even indexes, the endings between them at odd ones.
  const before = current.split(/(\r?\n)/);
  const after = content.split(/(\r?\n)/);
  const lines = (parts: string[]) => parts.filter((_, index) => index % 2 === 0);
  const endings = before.filter((_, index) => index % 2 === 1);
  const windows = endings.filter((ending) => ending === "\r\n").length;
  const common = windows * 2 >= endings.length ? "\r\n" : "\n";
  const kept = keptLines(lines(before), lines(after));
  const own = kept.map((line) => (line === undefined ? undefined : before[line * 2 + 1]));
  const following: (string | undefined)[] = Array.from({ length: own.length });
  for (let index = own.length - 2; index >= 0; index -= 1)
    following[index] = own[index + 1] ?? following[index + 1];
  let previous: string | undefined;
  return lines(after)
    .map((line, index) => {
      if (index * 2 + 1 >= after.length) return line;
      const neighbour = previous ?? following[index];
      const ending =
        own[index] ?? (neighbour === (following[index] ?? neighbour) ? neighbour : undefined);
      previous = ending ?? common;
      return `${line}${previous}`;
    })
    .join("");
}

interface StagedChange extends FileChange {
  readonly backupPath: string | null;
  readonly temporaryPath: string;
}

export interface FileChangeWriterOptions {
  readonly replace?: (temporaryPath: string, filePath: string) => Promise<void>;
}

interface FileLock {
  readonly release: () => Promise<void>;
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

async function acquireFileLock(filePath: string): Promise<FileLock> {
  const lockPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.askr-lock`);
  return {
    release: await acquireFilesystemLock(
      lockPath,
      `file transaction lock for ${JSON.stringify(filePath)}`,
    ),
  };
}

async function releaseFileLocks(locks: readonly FileLock[]): Promise<void> {
  await Promise.all([...locks].reverse().map((lock) => lock.release()));
}

async function readCurrentContent(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return null;
    throw error;
  }
}

function hasExpectedContent(
  change: FileChange,
): change is FileChange & { readonly expectedContent: string | null } {
  return Object.prototype.hasOwnProperty.call(change, "expectedContent");
}

async function remove(paths: readonly string[]): Promise<void> {
  await Promise.all(
    paths.map((filePath) => fs.rm(filePath, { force: true }).catch(() => undefined)),
  );
}

interface RestoreFailure {
  readonly filePath: string;
  readonly backupPath: string | null;
}

async function restore(changes: readonly StagedChange[]): Promise<RestoreFailure[]> {
  const failures: RestoreFailure[] = [];
  for (const change of [...changes].reverse()) {
    try {
      if (change.backupPath === null) {
        await fs.rm(change.filePath, { force: true });
        continue;
      }
      await fs.rename(change.backupPath, change.filePath);
    } catch {
      failures.push({ filePath: change.filePath, backupPath: change.backupPath });
    }
  }
  return failures;
}

async function writeOwnedFile(
  filePath: string,
  content: string | Buffer,
  mode: number | undefined,
  owned: string[],
): Promise<void> {
  const handle = await fs.open(filePath, "wx", mode ?? 0o644);
  owned.push(filePath);
  try {
    await handle.writeFile(content);
    if (mode !== undefined) await handle.chmod(mode);
  } finally {
    await handle.close();
  }
}

export async function writeFileChanges(
  changes: readonly FileChange[],
  options: FileChangeWriterOptions = {},
): Promise<void> {
  const ordered = [...changes].sort((left, right) => left.filePath.localeCompare(right.filePath));
  if (new Set(ordered.map((change) => change.filePath)).size !== ordered.length) {
    throw new Error("File changes contain duplicate target paths.");
  }
  const replace = options.replace ?? fs.rename;
  const guarded = ordered.filter(hasExpectedContent);
  const locks: FileLock[] = [];
  try {
    for (const change of guarded) {
      await fs.mkdir(path.dirname(change.filePath), { recursive: true });
      locks.push(await acquireFileLock(change.filePath));
    }
    for (const change of guarded) {
      if ((await readCurrentContent(change.filePath)) !== change.expectedContent) {
        throw new Error(`File changed before writing: ${change.filePath}`);
      }
    }
    await writeStagedChanges(ordered, replace);
  } finally {
    await releaseFileLocks(locks);
  }
}

async function writeStagedChanges(
  ordered: readonly FileChange[],
  replace: (temporaryPath: string, filePath: string) => Promise<void>,
): Promise<void> {
  const staged: StagedChange[] = [];
  const owned: string[] = [];
  try {
    for (const change of ordered) {
      await fs.mkdir(path.dirname(change.filePath), { recursive: true });
      const stat = await fs.stat(change.filePath).catch((error: unknown) => {
        if (isNodeError(error, "ENOENT")) return null;
        throw error;
      });
      const original = stat ? await fs.readFile(change.filePath) : null;
      const backupPath = stat
        ? path.join(
            path.dirname(change.filePath),
            `.${path.basename(change.filePath)}.askr-rollback-${randomUUID()}`,
          )
        : null;
      const temporaryPath = path.join(
        path.dirname(change.filePath),
        `.${path.basename(change.filePath)}.askr-change-${randomUUID()}`,
      );
      const mode = stat?.mode;
      if (backupPath && original !== null) await writeOwnedFile(backupPath, original, mode, owned);
      await writeOwnedFile(temporaryPath, change.content, mode, owned);
      staged.push({ ...change, backupPath, temporaryPath });
    }
  } catch (error) {
    await remove(owned);
    throw error;
  }

  const replaced: StagedChange[] = [];
  try {
    for (const change of staged) {
      await replace(change.temporaryPath, change.filePath);
      replaced.push(change);
    }
  } catch (error) {
    const failures = await restore(replaced);
    const preserved = new Set(failures.map((failure) => failure.backupPath));
    await remove(owned.filter((filePath) => !preserved.has(filePath)));
    const recovery = failures.map(({ filePath, backupPath }) =>
      backupPath
        ? `Restore ${JSON.stringify(filePath)} from ${JSON.stringify(backupPath)}.`
        : `Remove the newly created file ${JSON.stringify(filePath)}.`,
    );
    throw new Error(
      failures.length === 0
        ? "File replacement failed; completed changes were rolled back."
        : `File replacement failed and rollback was incomplete. ${recovery.join(" ")}`,
      { cause: error },
    );
  }
  await remove(owned);
}
