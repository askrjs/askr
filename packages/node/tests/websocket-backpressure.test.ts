import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServerApp, type ServerContext, type WebSocketLike } from "@askrjs/server";
import { createRouter } from "@askrjs/server/router";
import { describe, expect, it, vi } from "vite-plus/test";
import WebSocket from "ws";
import { listen } from "../src/index.js";

const mebibyte = 1_048_576;
const chunk = new Uint8Array(mebibyte);

interface Connection {
  readonly client: WebSocket;
  readonly socket: WebSocketLike;
  readonly context: ServerContext;
}

async function connect(
  run: (connection: Connection) => Promise<void>,
  websocket: true | { perMessageDeflate: boolean } = true,
): Promise<void> {
  let upgraded!: (value: [WebSocketLike, ServerContext]) => void;
  const handled = new Promise<[WebSocketLike, ServerContext]>((resolve) => (upgraded = resolve));
  const router = createRouter();
  router.ws("/", (socket, context) => upgraded([socket, context]));
  const server = await listen(createServerApp({ router }), { websocket });
  const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = new WebSocket(`ws://${origin}/`, {
    origin: `http://${origin}`,
    perMessageDeflate: websocket !== true,
  });
  client.on("error", () => undefined);
  try {
    await once(client, "open");
    const [socket, context] = await handled;
    await run({ client, socket, context });
  } finally {
    client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Sends until the peer stops accepting bytes. */
function fill(socket: WebSocketLike): void {
  for (let sent = 0; sent < 32; sent += 1) socket.send(chunk);
}

describe("WebSocket send backpressure", () => {
  it.each([true, { perMessageDeflate: true }] as const)(
    "should hold back a sender while its reader is paused (%j)",
    async (websocket) => {
      await connect(async ({ client, socket }) => {
        let received = 0;
        client.on("message", () => (received += 1));
        client.pause();
        let sent = 0;
        let largest = 0;
        const sending = (async () => {
          while (sent < 64) {
            socket.send(
              websocket === true ? chunk : crypto.getRandomValues(new Uint8Array(65_536)),
            );
            sent += 1;
            largest = Math.max(largest, socket.bufferedAmount);
            if (socket.bufferedAmount > 0) await socket.drain();
          }
        })();
        if (websocket === true) {
          await pause(200);
          expect(sent).toBeLessThan(64);
          expect(socket.bufferedAmount).toBeGreaterThan(0);
        }
        client.resume();
        await sending;
        await vi.waitFor(() => expect(received).toBe(64));
        expect(largest).toBeLessThan(2 * mebibyte);
        expect(socket.bufferedAmount).toBe(0);
      }, websocket);
    },
  );

  it("should settle a drain while other sends keep the queue busy", async () => {
    await connect(async ({ client, socket }) => {
      client.pause();
      // Larger than the network takes at once, so a write stays in flight for several turns.
      const large = new Uint8Array(8 * mebibyte);
      socket.send(large);
      let drained = false;
      void socket.drain().then(() => (drained = true));
      let producing = true;
      // Another producer that never lets the queue empty.
      const produce = () => {
        if (!producing) return;
        if (socket.bufferedAmount < 32 * mebibyte) socket.send(large);
        setImmediate(produce);
      };
      produce();
      client.resume();
      try {
        await vi.waitFor(() => expect(drained).toBe(true), 2_000);
        expect(socket.bufferedAmount).toBeGreaterThan(0);
      } finally {
        producing = false;
      }
    });
  });

  it("should let other events run between an idle drain and its caller", async () => {
    await connect(async ({ socket }) => {
      let ran = false;
      setImmediate(() => (ran = true));
      await socket.drain();
      expect(ran).toBe(true);
    });
  });

  it("should settle a waiting drain when the reader disconnects", async () => {
    await connect(async ({ client, socket, context }) => {
      client.pause();
      fill(socket);
      let drained = false;
      const waiting = socket.drain().then(() => (drained = true));
      await pause(100);
      expect(drained).toBe(false);
      client.terminate();
      await waiting;
      await vi.waitFor(() => expect(context.signal.aborted).toBe(true));
      // A sender that has not noticed the close must not starve the event loop.
      socket.send(chunk);
      let ran = false;
      setImmediate(() => (ran = true));
      await socket.drain();
      expect(ran).toBe(true);
    });
  });

  it("should keep a drain waiting while a close is still being sent", async () => {
    await connect(async ({ client, socket }) => {
      client.pause();
      fill(socket);
      socket.close(1000, "done");
      socket.send("late");
      let drained = false;
      const waiting = socket.drain().then(() => (drained = true));
      await pause(100);
      expect(drained).toBe(false);
      client.resume();
      await waiting;
    });
  });
});
