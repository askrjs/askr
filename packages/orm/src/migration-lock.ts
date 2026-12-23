/** Waiting for a migration lock that another runner holds, for both dialects. */
import { setTimeout as sleep } from "node:timers/promises";
import type { MigrationLockHolder, MigrationLockOptions } from "./adapter";

/** How often a runner that is still waiting says so again. */
const REPEAT_MS = 5000;

/**
 * Asks for the lock until `attempt` gets it. The waits grow to half a second, with jitter so
 * that many waiting runners do not ask in step.
 */
export async function waitForMigrationLock(
  attempt: () => boolean | Promise<boolean>,
  { signal, lockTimeoutMs, onWait }: MigrationLockOptions,
  holder?: () => Promise<MigrationLockHolder | undefined>,
): Promise<void> {
  const started = performance.now();
  let reported: number | undefined;
  for (let wait = 10; ; wait = Math.min(wait * 2, 500)) {
    signal?.throwIfAborted();
    if (await attempt()) return;
    const waited = performance.now() - started;
    const expired = lockTimeoutMs !== undefined && waited >= lockTimeoutMs;
    const report = reported === undefined || waited - reported >= REPEAT_MS;
    const held = report || expired ? await holder?.() : undefined;
    if (report) {
      reported = waited;
      onWait?.({ durationMs: waited, ...(held ? { holder: held } : {}) });
    }
    if (expired) {
      // PostgreSQL's code for a lock that is not available, so it is reported as a timeout.
      throw Object.assign(
        new Error(
          `Timed out after ${lockTimeoutMs} ms waiting for the migration lock${describeHolder(held)}.`,
        ),
        { code: "55P03" },
      );
    }
    const pause = wait * (0.5 + Math.random() / 2);
    await sleep(
      lockTimeoutMs === undefined ? pause : Math.min(pause, lockTimeoutMs - waited),
      undefined,
      signal ? { signal } : {},
    ).catch((error: unknown) => {
      signal?.throwIfAborted();
      throw error;
    });
  }
}

/** ", held by ..." when the database says who has the lock, and nothing otherwise. */
export function describeHolder(holder: MigrationLockHolder | undefined): string {
  if (!holder) return "";
  const application = holder.applicationName ? ` (application "${holder.applicationName}")` : "";
  return `, held by process ${holder.processId}${application}`;
}
