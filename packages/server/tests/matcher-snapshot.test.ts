import { describe, expect, it } from "vite-plus/test";
import { createMatcher } from "../src/router/matcher";

describe("route matcher", () => {
  it("should compile the source route collection once and retain an application snapshot", () => {
    let iterations = 0;
    const source = new Proxy(
      [
        {
          path: "/items/{id}",
          method: "GET",
          handler: (ctx: import("../src/contracts").ServerContext) => ctx.ok(),
        },
      ],
      {
        get(target, property, receiver) {
          if (property === Symbol.iterator) iterations += 1;
          return Reflect.get(target, property, receiver);
        },
      },
    );
    const matcher = createMatcher(source);
    expect(iterations).toBe(1);
    matcher.match("/items/one", "GET");
    matcher.match("/items/two", "GET");
    expect(iterations).toBe(1);
  });
});
