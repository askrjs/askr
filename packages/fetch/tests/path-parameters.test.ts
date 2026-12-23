import { describe, expect, it, vi } from "vite-plus/test";
import { createClient, defineApi, del, text, type FetchResult } from "../src";
import type { ParameterStyle } from "../src/types";

async function send(
  template: string,
  params: Record<string, unknown>,
  { baseUrl = "https://x.test/api", style = "simple" as ParameterStyle } = {},
): Promise<{ result: FetchResult; sent: string | undefined }> {
  const transport = vi.fn(async (_request: Request) => new Response("ok"));
  const spec = Object.fromEntries(Object.keys(params).map((name) => [name, { style }]));
  const client = createClient(
    defineApi({
      remove: del(template).params<Record<string, unknown>>(spec).returns(text()),
    }),
    { baseUrl, fetch: transport },
  );
  const result = await client.remove({ params });
  return { result, sent: transport.mock.calls[0]?.[0].url };
}

describe("path parameters that would change the address", () => {
  it.each<[string, Record<string, unknown>, string, ParameterStyle?]>([
    ["/users/{userId}/posts/{id}", { userId: 7, id: ".." }, "id"],
    ["/users/{id}", { id: "." }, "id"],
    ["/users/{id}", { id: "" }, "id"],
    ["/files/{name}/meta", { name: ".." }, "name"],
    ["/users/{id}", { id: [] }, "id"],
    ["/users/{id}", { id: [""] }, "id"],
    ["/users/{a}{b}", { a: "", b: "" }, "a"],
    ["/users/{id}", { id: [".."] }, "id"],
    ["/users/{id}", { id: null }, "id"],
    ["/users/{id}", { id: undefined }, "id"],
    ["/users/{id}", { id: [null] }, "id"],
    ["/users/{id}", { id: [7, undefined] }, "id"],
    ["/files/.{ext}", { ext: "" }, "ext"],
    ["/files/.{ext}", { ext: "." }, "ext"],
    ["/files/%2e{ext}", { ext: "." }, "ext"],
    ["/files/{name}.", { name: "." }, "name"],
    ["/files/{a}{b}", { a: ".", b: "." }, "a"],
    ["/files\\{id}", { id: ".." }, "id"],
    ["/files/{id}", { id: "" }, "id", "label"],
  ])("fails %s with %j before sending", async (template, params, name, style) => {
    for (const baseUrl of ["https://x.test/api", "https://x.test/api/"]) {
      const { result, sent } = await send(template, params, { baseUrl, ...(style && { style }) });
      expect(sent).toBeUndefined();
      expect(result).toMatchObject({ ok: false, kind: "request", status: 0 });
      expect(!result.ok && String(result.error)).toMatch(
        new RegExp(`path parameter:? ${name}\\b`, "i"),
      );
    }
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["/users/{id}", { id: 0 }, "/users/0"],
    ["/users/{id}", { id: "..." }, "/users/..."],
    ["/users/{id}", { id: "%2e%2e" }, "/users/%252e%252e"],
    ["/users/{id}", { id: "..\\..\t\n" }, "/users/..%5C..%09%0A"],
    ["/users/{id}", { id: ["", ""] }, "/users/,"],
    ["/files/{name}.json", { name: ".." }, "/files/...json"],
    ["/files/{name}.json", { name: "." }, "/files/..json"],
    ["/files/a.{ext}", { ext: "." }, "/files/a.."],
    ["/files/{name}.json", { name: "" }, "/files/.json"],
    ["/files/{name}.json", { name: [] }, "/files/.json"],
    ["/files/v{version}", { version: "" }, "/files/v"],
    ["/search?q={q}", { q: "" }, "/search?q="],
    ["/search?q={q}", { q: ".." }, "/search?q=.."],
  ])("sends %s with %j unchanged", async (template, params, path) => {
    const { result, sent } = await send(template, params);
    expect(result.ok).toBe(true);
    expect(sent).toBe(`https://x.test/api${path}`);
  });

  it("keeps the template's segments for random values", async () => {
    const pieces = ["", ".", "..", "%2e", "%2E.", "/", "\\", "\t", "\n", "\r", " ", "?", "#", "a"];
    let seed = 1;
    const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    const value = () =>
      Array.from({ length: random(4) }, () => pieces[random(pieces.length)]).join("");
    const template = "/a/{p}/b/{q}.json/.{r}/{s}{t}/c";
    let delivered = 0;
    let refused = 0;
    for (let run = 0; run < 2000; run++) {
      const params = { p: value(), q: value(), r: value(), s: value(), t: value() };
      const { result, sent } = await send(template, params);
      if (sent === undefined) {
        refused++;
        expect(result).toMatchObject({ kind: "request" });
        continue;
      }
      delivered++;
      const url = new URL(sent);
      expect(url.search + url.hash).toBe("");
      const actual = url.pathname.split("/");
      const expected = `/api${template}`.split("/");
      expect(actual).toHaveLength(expected.length);
      expect(actual.map(decodeURIComponent)).toEqual(
        expected.map((segment) =>
          segment.replace(/\{(\w)\}/g, (_, name: keyof typeof params) => params[name]),
        ),
      );
    }
    expect(delivered).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
  });
});
