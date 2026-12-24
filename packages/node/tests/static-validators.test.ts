import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { Agent, request as nodeRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { serve, type ServedApplication } from "../src/index.js";

let root: string;
let served: ServedApplication;
let agent: Agent;

/** A file changed in the current second has no date yet. */
const nextSecond = () =>
  new Promise((resolve) => setTimeout(resolve, 1_010 - (Date.now() % 1_000)));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "askr-node-validators-"));
  await writeFile(join(root, "page.txt"), "first");
  await nextSecond();
  served = await serve(
    { fetch: async () => new Response("app") },
    { assets: { root }, signals: false },
  );
  agent = new Agent({ keepAlive: true, maxSockets: 1 });
});

afterEach(async () => {
  agent.destroy();
  await served.close();
  await rm(root, { recursive: true, force: true });
});

interface Answer {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

function get(headers: Record<string, string> = {}, method = "GET"): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = nodeRequest(`${served.url}/page.txt`, { method, headers, agent });
    request.once("error", reject);
    request.once("response", (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (body += chunk));
      response.once("end", () =>
        resolve({ status: response.statusCode!, headers: response.headers, body }),
      );
    });
    request.end();
  });
}

const past = "Mon, 01 Jan 2001 00:00:00 GMT";
const future = "Fri, 01 Jan 2100 00:00:00 GMT";

describe("static file validators", () => {
  it("should send an entity tag and a modification date", async () => {
    for (const method of ["GET", "HEAD"]) {
      const answer = await get({}, method);
      expect(answer.status).toBe(200);
      expect(answer.headers.etag).toMatch(/^W\/"[^"]+"$/u);
      const modified = Date.parse(answer.headers["last-modified"]!);
      expect(Math.abs(Date.now() - modified)).toBeLessThan(60_000);
    }
  });

  it("should answer 304 without a body while the client's copy is current", async () => {
    const first = await get();
    const tag = first.headers.etag!;
    const conditions: Record<string, string>[] = [
      { "if-none-match": tag },
      { "if-none-match": tag.slice(2) },
      { "if-none-match": `"other", ${tag}` },
      { "if-none-match": "*" },
      { "if-none-match": tag, "if-modified-since": past },
      { "if-modified-since": first.headers["last-modified"]! },
      { "if-modified-since": future },
    ];
    for (const method of ["GET", "HEAD"]) {
      for (const headers of conditions) {
        const answer = await get(headers, method);
        expect(answer).toMatchObject({ status: 304, body: "" });
        expect(answer.headers.etag).toBe(tag);
        expect(answer.headers["cache-control"]).toBe("no-cache");
        expect(answer.headers["content-length"]).toBeUndefined();
      }
    }
    // The connection is still in step after all the bodiless answers.
    expect(await get()).toMatchObject({ status: 200, body: "first" });
  });

  it("should send the file when the client's copy does not match", async () => {
    for (const headers of [
      { "if-none-match": 'W/"other"' },
      { "if-none-match": 'W/"other"', "if-modified-since": future },
      { "if-modified-since": past },
      { "if-modified-since": "yesterday" },
    ] as Record<string, string>[]) {
      expect(await get(headers)).toMatchObject({ status: 200, body: "first" });
    }
  });

  it("should send a file replaced by one of the same size and modification time", async () => {
    const path = join(root, "page.txt");
    const fixed = new Date("1985-10-26T08:15:00Z");
    await utimes(path, fixed, fixed);
    await nextSecond();
    const first = await get();
    // Builds that normalize timestamps give every revision the same size and time.
    await writeFile(path, "later");
    await utimes(path, fixed, fixed);
    expect((await stat(path)).mtimeMs).toBe(fixed.getTime());
    for (const headers of [
      { "if-none-match": first.headers.etag! },
      { "if-modified-since": first.headers["last-modified"]! },
    ] as Record<string, string>[]) {
      expect(await get(headers)).toMatchObject({ status: 200, body: "later" });
    }
  });

  it("should not date a file that a later write in the same second could match", async () => {
    await nextSecond();
    await writeFile(join(root, "page.txt"), "early");
    const first = await get();
    expect(first.headers["last-modified"]).toBeUndefined();
    expect(first.headers.etag).toBeDefined();
    const now = new Date().toUTCString();
    await writeFile(join(root, "page.txt"), "again");
    expect(await get({ "if-modified-since": now })).toMatchObject({ status: 200, body: "again" });
    expect(await get({ "if-none-match": first.headers.etag! })).toMatchObject({ status: 200 });
  });

  it("should not date a file modified in the future", async () => {
    const later = new Date("2100-01-01T00:00:00Z");
    await utimes(join(root, "page.txt"), later, later);
    const answer = await get();
    expect(answer.headers["last-modified"]).toBeUndefined();
    expect(await get({ "if-none-match": answer.headers.etag! })).toMatchObject({ status: 304 });
  });

  it("should still answer a range request with the whole file", async () => {
    const tag = (await get()).headers.etag!;
    expect(await get({ range: "bytes=0-1", "if-range": tag })).toMatchObject({
      status: 200,
      body: "first",
    });
  });
});
