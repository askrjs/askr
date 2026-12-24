import { describe, expect, it, vi } from "vite-plus/test";
import { createFetch, multipart, text, type ClientOptions } from "../src/index";
import type { RequestContext } from "../src/types";

/** Answers after a moment, unless the request is aborted first. */
const slow = async (request: Request): Promise<Response> => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  request.signal.throwIfAborted();
  return new Response("done");
};

describe("timeout values", () => {
  const call = (options: ClientOptions, timeout?: number) =>
    createFetch({ fetch: slow, ...options })({ url: "https://x.test", response: text(), timeout });

  it.each([Infinity, 2 ** 31, Number.MAX_SAFE_INTEGER])(
    "should not time out early given %s",
    async (timeout) => {
      expect(await call({ timeout })).toMatchObject({ kind: "success", data: "done" });
      expect(await call({ timeout: 1 }, timeout)).toMatchObject({ kind: "success" });
    },
  );

  it("should report NaN as a request failure without sending", async () => {
    const transport = vi.fn(slow);
    expect(await call({ fetch: transport }, Number.NaN)).toMatchObject({ kind: "request" });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([0, -1])("should time out given %s", async (timeout) => {
    expect(await call({}, timeout)).toMatchObject({ kind: "timeout" });
  });

  it("should give middleware no deadline when there is no timeout", async () => {
    const seen = vi.fn();
    await call({
      timeout: Infinity,
      middleware: [
        (context: RequestContext, next) => {
          seen(context.deadline);
          return next(context);
        },
      ],
    });
    expect(seen).toHaveBeenCalledWith(undefined);
  });
});

describe("multipart bodies", () => {
  it("should carry their own boundary despite a configured content type", async () => {
    const form = new FormData();
    form.set("name", "Ada");
    let sent: FormData | undefined;
    const request = createFetch({
      headers: { "content-type": "application/json" },
      fetch: async (value) => {
        sent = await value.formData();
        return new Response("ok");
      },
    });
    const result = await request({
      url: "https://x.test",
      method: "POST",
      body: form,
      bodyCodec: multipart(),
      response: text(),
    });
    expect(result).toMatchObject({ kind: "success" });
    expect(sent?.get("name")).toBe("Ada");
  });
});
