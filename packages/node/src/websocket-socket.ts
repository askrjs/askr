import type { WebSocketLike } from "@askrjs/server";
import { WebSocket } from "ws";

/** Messages held while the handler has not subscribed; more than this closes the socket. */
const maxBufferedMessages = 256;
/** Smallest byte limit for held messages; a larger `maxPayload` raises it to fit one message. */
const minBufferedBytes = 1_048_576;
/** How long a close waits behind held messages for a handler that neither subscribes nor returns. */
const maxCloseHold = 30_000;

type Listener<Value> = (value: Value) => void | Promise<void>;
type Message = string | Uint8Array;
type CloseEvent = Parameters<Parameters<WebSocketLike["onClose"]>[0]>[0];

/** Contains a listener failure, including the rejection of an async listener. */
async function notify<Value>(
  socket: WebSocket,
  listener: Listener<Value>,
  value: Value,
): Promise<void> {
  try {
    await listener(value);
  } catch {
    if (socket.readyState === WebSocket.OPEN) socket.close(1011, "WebSocket listener failed");
  }
}

function decode(data: WebSocket.RawData, binary: boolean): Message {
  if (!binary) return data.toString();
  const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/**
 * Adapts a `ws` socket for an application handler. A handler may await before it subscribes, so
 * listening starts here: messages are held until the first `onMessage`, and an error or close
 * until someone asks for it. A close never overtakes held messages. Once the handler has
 * settled without subscribing to messages, they are no longer held.
 */
export function socketLike(
  socket: WebSocket,
  maxPayload: number,
): { readonly socket: WebSocketLike; handlerSettled(): void } {
  const maxBufferedBytes = Math.max(maxPayload, minBufferedBytes);
  const messages = new Set<{ listener: Listener<Message> }>();
  const errors = new Set<{ listener: Listener<Error> }>();
  const closes = new Set<{ listener: Listener<CloseEvent>; notified?: boolean }>();
  /** `undefined` once a message listener has received the backlog, or it has been dropped. */
  let backlog: Message[] | undefined = [];
  let backlogBytes = 0;
  let overflowed = false;
  let flushing = false;
  let closeHold: NodeJS.Timeout | undefined;
  let failure: Error | undefined;
  let closed: CloseEvent | undefined;
  /** Sends made and sends `ws` has finished with, written or failed. */
  let sends = 0;
  let completed = 0;
  /** Callers of `drain()`, each waiting for the sends made before it; oldest first. */
  const drains = new Set<{ readonly target: number; readonly resolve: () => void }>();

  // Never resolves in a microtask: a loop of send and drain must leave room for socket events.
  const settle = (through: number) => {
    for (const waiter of drains) {
      if (waiter.target > through) return;
      drains.delete(waiter);
      setImmediate(waiter.resolve);
    }
  };
  // While closing, a failed send reports back at once, so only the close ends the wait.
  const sent = () => {
    completed += 1;
    if (socket.readyState === WebSocket.OPEN) settle(completed);
  };
  socket.once("close", () => settle(sends));
  const drain = () =>
    new Promise<void>((resolve) => {
      const idle = socket.readyState === WebSocket.OPEN && completed === sends;
      if (idle || socket.readyState === WebSocket.CLOSED) setImmediate(resolve);
      else drains.add({ target: sends, resolve });
    });

  const deliver = <Value>(listeners: Set<{ listener: Listener<Value> }>, value: Value) => {
    for (const { listener } of [...listeners]) void notify(socket, listener, value);
  };
  const deliverClose = () => {
    if (!closed || backlog?.length) return;
    clearTimeout(closeHold);
    for (const registration of [...closes]) {
      if (registration.notified) continue;
      registration.notified = true;
      void notify(socket, registration.listener, closed);
    }
  };
  // Subscriptions made in one synchronous block share a flush: messages, then error, then close.
  const flush = () => {
    flushing = false;
    if (backlog && messages.size) {
      const held = backlog;
      backlog = undefined;
      for (const message of held) deliver(messages, message);
    }
    if (failure && errors.size) {
      deliver(errors, failure);
      failure = undefined;
    }
    deliverClose();
  };
  const scheduleFlush = () => {
    if (flushing) return;
    flushing = true;
    queueMicrotask(flush);
  };

  socket.on("message", (data: WebSocket.RawData, binary: boolean) => {
    if (overflowed) return;
    if (!backlog) {
      if (messages.size) deliver(messages, decode(data, binary));
      return;
    }
    const size = Array.isArray(data)
      ? data.reduce((total, part) => total + part.byteLength, 0)
      : data.byteLength;
    if (backlog.length >= maxBufferedMessages || backlogBytes + size > maxBufferedBytes) {
      // A stream with a gap is worse than none, so the whole backlog goes.
      overflowed = true;
      backlog = undefined;
      socket.close(1008, "WebSocket receive buffer exceeded");
      return;
    }
    const message = decode(data, binary);
    // Copy binary data so a held message does not retain the larger network chunk.
    backlog.push(typeof message === "string" ? message : new Uint8Array(message));
    backlogBytes += size;
  });
  socket.on("error", (error: Error) => {
    if (errors.size && !flushing) deliver(errors, error);
    else failure = error;
  });
  socket.once("close", (code: number, reason: Buffer) => {
    closed = { code, reason: reason.toString(), wasClean: code !== 1006 };
    if (backlog?.length) {
      // A handler may be waiting for this very event before it subscribes or returns.
      closeHold = setTimeout(() => {
        backlog = undefined;
        deliverClose();
      }, maxCloseHold).unref();
    }
    if (!flushing) deliverClose();
  });

  const register = <Entry>(entries: Set<Entry>, entry: Entry, pending: unknown): (() => void) => {
    entries.add(entry);
    if (pending) scheduleFlush();
    return () => void entries.delete(entry);
  };

  return {
    socket: {
      send: (data) => {
        socket.send(data, sent);
        sends += 1;
      },
      get bufferedAmount() {
        return socket.bufferedAmount;
      },
      drain,
      close: (code, reason) => socket.close(code, reason),
      onMessage: (listener) => register(messages, { listener }, backlog),
      onClose: (listener) => register(closes, { listener }, closed),
      onError: (listener) => register(errors, { listener }, failure),
    },
    handlerSettled() {
      if (messages.size) return;
      backlog = undefined;
      deliverClose();
    },
  };
}
