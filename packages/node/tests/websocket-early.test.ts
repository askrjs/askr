import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServerApp, type ServerContext, type WebSocketLike } from "@askrjs/server";
import { createRouter } from "@askrjs/server/router";
import { describe, expect, it, vi } from "vite-plus/test";
import WebSocket from "ws";
import { listen } from "../src/index.js";

interface Connection {
  readonly client: WebSocket;
  readonly socket: WebSocketLike;
  readonly context: ServerContext;
  /** Lets the handler return, or fail with `error`. */
  finish(error?: Error): Promise<void>;
  /** Resolves once the server has read everything sent so far. */
  received(): Promise<void>;
}

/** Connects a client to a handler that has not subscribed to anything yet. */
async function connect(run: (connection: Connection) => Promise<void>): Promise<void> {
  let upgraded!: (value: [WebSocketLike, ServerContext]) => void;
  const handled = new Promise<[WebSocketLike, ServerContext]>((resolve) => (upgraded = resolve));
  let release!: (error?: Error) => void;
  const released = new Promise<void>((resolve, reject) => {
    release = (error) => (error ? reject(error) : resolve());
  });
  const router = createRouter();
  router.ws("/", async (socket, context) => {
    upgraded([socket, context]);
    await released;
  });
  const server = await listen(createServerApp({ router }), { websocket: true });
  const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = new WebSocket(`ws://${origin}/`, { origin: `http://${origin}` });
  client.on("error", () => undefined);
  try {
    await once(client, "open");
    const [socket, context] = await handled;
    await run({
      client,
      socket,
      context,
      async finish(error) {
        release(error);
        await new Promise((resolve) => setImmediate(resolve));
      },
      async received() {
        const pong = once(client, "pong");
        client.ping();
        await pong;
      },
    });
  } finally {
    release();
    client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function disconnected({ context }: Connection): Promise<void> {
  if (!context.signal.aborted) await once(context.signal, "abort");
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

describe("WebSocket events before the first subscription", () => {
  it("should deliver early messages in order ahead of later ones", async () => {
    await connect(async ({ client, socket, received }) => {
      client.send("one");
      client.send(new Uint8Array([2]));
      await received();
      const messages: unknown[] = [];
      const others: unknown[] = [];
      socket.onMessage((message) => void messages.push(message));
      socket.onMessage((message) => void others.push(message));
      client.send("three");
      await expect.poll(() => messages.length).toBe(3);
      expect(messages).toEqual(["one", new Uint8Array([2]), "three"]);
      expect(others).toEqual(messages);

      const late: unknown[] = [];
      socket.onMessage((message) => void late.push(message));
      client.send("four");
      await expect.poll(() => late).toEqual(["four"]);
    });
  });

  it("should deliver messages and then the close event after the client has left", async () => {
    await connect(async (connection) => {
      const { client, socket } = connection;
      client.send("one");
      client.send("two");
      client.close(4000, "bye");
      await disconnected(connection);
      const events: unknown[] = [];
      socket.onClose((event) => void events.push(event));
      socket.onMessage((message) => void events.push(message));
      await turn();
      expect(events).toEqual(["one", "two", { code: 4000, reason: "bye", wasClean: true }]);
    });
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("boom");
      },
    ],
    [
      "rejects",
      async () => {
        throw new Error("boom");
      },
    ],
  ])("should close with 1011 when a listener %s on a replayed message", async (_name, listener) => {
    await connect(async ({ client, socket, received }) => {
      client.send("early");
      await received();
      const closed = once(client, "close");
      socket.onMessage(listener);
      const [code] = await closed;
      expect(code).toBe(1011);
    });
  });

  it.each([
    ["256 messages", Array.from({ length: 256 }, () => "x")],
    ["1 MiB", ["x".repeat(524_288), "x".repeat(524_288)]],
  ])("should hold %s", async (_name, sent) => {
    await connect(async ({ client, socket, received }) => {
      for (const message of sent) client.send(message);
      await received();
      const messages: unknown[] = [];
      socket.onMessage((message) => void messages.push(message));
      await turn();
      expect(messages).toHaveLength(sent.length);
    });
  });

  it.each([
    ["messages", Array.from({ length: 257 }, () => "x")],
    ["bytes", ["x".repeat(524_288), "x".repeat(524_289)]],
  ])("should close with 1008 and drop the backlog past the %s limit", async (_name, sent) => {
    await connect(async ({ client, socket }) => {
      const closed = once(client, "close");
      for (const message of sent) client.send(message);
      const [code, reason] = await closed;
      expect(code).toBe(1008);
      expect(reason.toString()).toBe("WebSocket receive buffer exceeded");
      const messages: unknown[] = [];
      socket.onMessage((message) => void messages.push(message));
      await turn();
      expect(messages).toEqual([]);
    });
  });

  it("should drop the backlog when the handler returns without subscribing", async () => {
    await connect(async (connection) => {
      const { client, socket, finish } = connection;
      client.send("unwanted");
      client.close();
      await disconnected(connection);
      await finish();
      const messages: unknown[] = [];
      let closes = 0;
      socket.onMessage((message) => void messages.push(message));
      socket.onClose(() => void (closes += 1));
      await turn();
      expect(messages).toEqual([]);
      expect(closes).toBe(1);
    });
  });

  it("should not let a close subscribed first overtake held messages", async () => {
    await connect(async (connection) => {
      const { client, socket } = connection;
      const events: unknown[] = [];
      socket.onClose(() => void events.push("close"));
      client.send("one");
      client.send("two");
      client.close();
      await disconnected(connection);
      await turn();
      socket.onMessage((message) => void events.push(message));
      await turn();
      expect(events).toEqual(["one", "two", "close"]);
    });
  });

  it("should hold a close subscribed after the disconnect behind held messages", async () => {
    await connect(async (connection) => {
      const { client, socket } = connection;
      client.send("one");
      client.close();
      await disconnected(connection);
      const events: unknown[] = [];
      socket.onClose(() => void events.push("close"));
      await turn();
      socket.onMessage((message) => void events.push(message));
      await turn();
      expect(events).toEqual(["one", "close"]);
    });
  });

  it.each([
    ["returns", undefined],
    ["fails", new Error("boom")],
  ])("should deliver the close once a handler that %s never subscribed", async (_name, error) => {
    await connect(async (connection) => {
      const { client, socket, finish } = connection;
      let closes = 0;
      socket.onClose(() => void (closes += 1));
      client.send("unread");
      client.close();
      await disconnected(connection);
      await turn();
      expect(closes).toBe(0);
      await finish(error);
      await expect.poll(() => closes).toBe(1);
    });
  });

  it("should not hold the close forever for a handler that waits for it", async () => {
    await connect(async (connection) => {
      const { client, socket } = connection;
      let closes = 0;
      socket.onClose(() => void (closes += 1));
      client.send("unread");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        client.close();
        await disconnected(connection);
        await vi.advanceTimersByTimeAsync(29_000);
        expect(closes).toBe(0);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(closes).toBe(1);
      } finally {
        vi.useRealTimers();
      }
      const messages: unknown[] = [];
      socket.onMessage((message) => void messages.push(message));
      await turn();
      expect(messages).toEqual([]);
    });
  });

  it("should discard messages once a handler has returned without subscribing", async () => {
    await connect(async ({ client, socket, finish, received }) => {
      client.send("before");
      await finish();
      for (let index = 0; index < 300; index += 1) client.send("unwanted");
      await received();
      expect(client.readyState).toBe(WebSocket.OPEN);

      const messages: unknown[] = [];
      socket.onMessage((message) => void messages.push(message));
      client.send("after");
      await expect.poll(() => messages).toEqual(["after"]);
    });
  });
});
