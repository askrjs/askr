import { createServer, type Server, type Socket } from "node:net";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { postgres } from "../src/postgres";
import { settlesWithin } from "./fixtures/databases.fixture";

/** One PostgreSQL protocol message: a type byte, its length and its body. */
function message(type: string, body: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header.write(type);
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

/**
 * Accepts a login and ends the session in the same packet, so the client parses the FATAL error
 * in the same tick as the message that makes the connection ready.
 */
const farewell = Buffer.concat([
  message("R", Buffer.alloc(4)),
  message("Z", Buffer.from("I")),
  message("E", Buffer.from("SFATAL\0C57P01\0Mterminated at login\0\0")),
]);

const sockets: Socket[] = [];
let server: Server;
let adapter: DatabaseAdapter;

beforeAll(async () => {
  server = createServer((socket) => {
    sockets.push(socket);
    socket.once("data", () => socket.end(farewell));
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const url = `postgresql://askr@127.0.0.1:${port}/askr`;
  adapter = await postgres({ url, shadowUrl: `${url}_shadow`, pool: { max: 1 } }).open();
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await adapter.close?.();
  server.close();
});

const one = { text: "SELECT 1", values: [] };

it.each([
  ["transaction", () => adapter.transaction(async (tx) => tx.execute(one))],
  ["session", () => adapter.session!(async (session) => session.execute(one))],
  ["stream", async () => void (await adapter.stream!(one)[Symbol.asyncIterator]().next())],
  ["query", () => adapter.execute(one)],
])("should reject a %s whose new connection is terminated at once", async (_, operation) => {
  await settlesWithin(expect(operation()).rejects.toMatchObject({ message: /terminat/i }));
});
