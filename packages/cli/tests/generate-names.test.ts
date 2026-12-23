import { describe, expect, it } from "vite-plus/test";
import { generateFiles } from "../src/generate/generator";
import { expectClientsToTypecheck, generateFrom, returns, spec } from "./helpers/generated-client";

const string = { type: "string" };

describe("documents without schemas or operations", () => {
  it("generates an index that type-checks", async () => {
    await expectClientsToTypecheck(
      [
        { openapi: "3.1.0", paths: {} },
        { openapi: "3.1.0", paths: { "/a": returns("a", string) } },
        spec({ A: string }),
      ].map((document) => ({
        files: generateFiles(document),
        consumer: `import { createApiClient } from "./index"; void createApiClient();`,
      })),
    );
  }, 30_000);
});
