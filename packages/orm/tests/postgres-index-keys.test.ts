import { describe, expect, it } from "vite-plus/test";
import { indexKeys } from "../src/postgres-tooling";

describe("reading the keys of an index definition", () => {
  it("should read quoted text with doubled quotes in a key's clauses", () => {
    expect(
      indexKeys(
        `CREATE INDEX i ON public.t USING gist (a gist_trgm_ops (siglen='it''s, )'), b DESC)`,
        "gist",
        ["a", "b"],
      ),
    ).toEqual([`a gist_trgm_ops (siglen='it''s, )')`, "b DESC"]);
  });

  it("should finish quickly on an unclosed option made of quotes", () => {
    const definition = `CREATE INDEX i ON public.t USING btree (a x ('${"''".repeat(5_000)}`;
    const started = performance.now();

    indexKeys(definition, "btree", ["a"]);

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
