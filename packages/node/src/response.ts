import type { ServerResponse } from "node:http";

export function isEventStream(response: Response): boolean {
  const type = response.headers.get("content-type")?.split(";", 1)[0]!.trim().toLowerCase();
  return type === "text/event-stream";
}

function writeHeaders(response: Response, target: ServerResponse): void {
  const cookies =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") target.setHeader(key, value);
  });
  if (cookies.length) target.setHeader("set-cookie", cookies);
}

function waitForDrain(response: ServerResponse): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      response.off("drain", drained);
      response.off("close", closed);
      response.off("error", failed);
    };
    const drained = () => {
      cleanup();
      resolve();
    };
    const closed = () => {
      cleanup();
      resolve();
    };
    const failed = (error: Error) => {
      cleanup();
      reject(error);
    };
    response.once("drain", drained);
    response.once("close", closed);
    response.once("error", failed);
  });
}

function disconnectError(): Error {
  const error = new Error("Node response closed before the Web response completed.");
  error.name = "AbortError";
  return error;
}

export async function writeNodeResponse(
  response: Response,
  target: ServerResponse,
  method?: string,
): Promise<void> {
  if (target.destroyed || target.writableEnded) {
    void response.body?.cancel(disconnectError()).catch(() => undefined);
    return;
  }
  try {
    target.statusCode = response.status;
    target.statusMessage = response.statusText;
    writeHeaders(response, target);
  } catch (error) {
    void response.body?.cancel(error).catch(() => undefined);
    throw error;
  }
  if (method === "HEAD") {
    void response.body?.cancel("HEAD responses do not include a body").catch(() => undefined);
    target.end();
    return;
  }
  if (!response.body) {
    target.end();
    return;
  }
  const reader = response.body.getReader();
  let disconnected = false;
  const onClose = () => {
    disconnected = true;
    void reader.cancel(disconnectError()).catch(() => undefined);
  };
  target.once("close", onClose);
  try {
    // A subscriber waits for the headers to open, and the first event can be far off.
    if (isEventStream(response)) target.flushHeaders();
    for (;;) {
      if (disconnected) return;
      const part = await reader.read();
      if (part.done || disconnected) break;
      if (!target.write(part.value)) await waitForDrain(target);
    }
    if (!disconnected) target.end();
  } catch (error) {
    if (disconnected) return;
    // Application cleanup must not delay destroying a failed transport or releasing its reader.
    void reader.cancel(error).catch(() => undefined);
    target.destroy(error instanceof Error ? error : undefined);
  } finally {
    target.off("close", onClose);
    reader.releaseLock();
  }
}
