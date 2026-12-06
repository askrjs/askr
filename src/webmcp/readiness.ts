import { logger } from '../common/logger';

function readinessObserver(owner: Document | undefined) {
  try {
    const context = (
      owner as
        | (Document & {
            modelContext?: {
              waitForToolsUntil?: (ready: Promise<unknown>) => void;
            };
          })
        | undefined
    )?.modelContext;
    const wait = context?.waitForToolsUntil;
    if (typeof wait === 'function') return wait.bind(context);
  } catch (error) {
    logger.error('[Askr] Could not read WebMCP readiness support:', error);
  }
}

function notifyReadiness(
  observe: (ready: Promise<unknown>) => void,
  ready: Promise<unknown>
): boolean {
  try {
    observe(ready);
    return true;
  } catch (error) {
    logger.error('[Askr] Could not signal WebMCP readiness:', error);
    return false;
  }
}

/** Ask the owning browser document to wait for application-owned tool setup. */
export function waitForWebMcpToolsUntil(
  ready: Promise<unknown>,
  ownerDocument: Document | undefined = globalThis.document
): boolean {
  const observe = readinessObserver(ownerDocument);
  return observe ? notifyReadiness(observe, ready) : false;
}

/** Keep browser discovery pending until framework work settles or loses ownership. */
export function beginWebMcpReadiness(
  ownerDocument: Document,
  signal: AbortSignal
): (() => void) | undefined {
  if (signal.aborted) return;
  const observe = readinessObserver(ownerDocument);
  if (!observe || signal.aborted) return;
  let resolve!: () => void;
  const ready = new Promise<void>((settle) => {
    resolve = settle;
  });
  const finish = () => {
    signal.removeEventListener('abort', finish);
    resolve();
  };
  signal.addEventListener('abort', finish, { once: true });
  if (notifyReadiness(observe, ready)) return finish;
  finish();
}
