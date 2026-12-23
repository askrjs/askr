import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { expect } from "vite-plus/test";
import { generateFiles, loadOpenApi } from "../../src/generate/generator";

export type Files = ReturnType<typeof generateFiles>;
export type Json = Record<string, any>;

export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
export const jsonContent = (schema: Json) => ({ content: { "application/json": { schema } } });
export const returns = (operationId: string, schema: Json) => ({
  get: { operationId, responses: { "200": jsonContent(schema) } },
});
export const spec = (schemas: Json, paths: Json = {}) => ({
  openapi: "3.1.0",
  info: { title: "t", version: "1" },
  paths,
  components: { schemas },
});

/** Generates from a document that is read from disk, as `askr generate` reads it. */
export const generateFrom = (document: Json) => generateFromDocuments({ "openapi.json": document });

/** Writes JSON documents to a temporary directory and generates from `openapi.json`. */
export async function generateFromDocuments(documents: Record<string, Json>): Promise<Files> {
  const root = await mkdtemp(join(tmpdir(), "askr-openapi-documents-"));
  try {
    for (const [name, document] of Object.entries(documents)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), JSON.stringify(document));
    }
    return generateFiles(await loadOpenApi(join(root, "openapi.json")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Type-checks every client in one program, in strict mode, with and without
 * `exactOptionalPropertyTypes`. A consumer is an extra module beside the client.
 */
export async function expectClientsToTypecheck(
  clients: { files: Files; consumer?: string }[],
  exactSettings = [false, true],
) {
  const root = await mkdtemp(join(tmpdir(), "askr-generated-types-"));
  try {
    const rootNames: string[] = [];
    for (const [index, { files, consumer = "export {};" }] of clients.entries()) {
      for (const [name, content] of [...Object.entries(files), ["consumer.ts", consumer]]) {
        const path = join(root, String(index), name!);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content!);
        if (name!.endsWith(".ts")) rootNames.push(path);
      }
    }
    await symlink(join(process.cwd(), "../../node_modules"), join(root, "node_modules"), "dir");
    for (const exactOptionalPropertyTypes of exactSettings) {
      const program = ts.createProgram({
        rootNames,
        options: {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          target: ts.ScriptTarget.ES2022,
          strict: true,
          exactOptionalPropertyTypes,
          skipLibCheck: true,
          noUnusedLocals: true,
          noEmit: true,
        },
      });
      const errors = ts
        .getPreEmitDiagnostics(program)
        .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
        .map(
          (diagnostic) =>
            `${diagnostic.file?.fileName.slice(root.length) ?? ""}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`,
        );
      expect(errors).toEqual([]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Type-checks one client, as `expectClientsToTypecheck` does. */
export const expectClientToTypecheck = (files: Files) => expectClientsToTypecheck([{ files }]);

/** Compiles a client and returns its `createApiClient`. */
export async function loadClient(files: Files) {
  // Inside the package, so the client's runtime imports resolve.
  const root = await mkdtemp(join(process.cwd(), ".openapi-client-"));
  try {
    const path = join(root, "api.mjs");
    const { outputText } = ts.transpileModule(files["api.ts"], {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    await writeFile(path, outputText);
    return (await import(pathToFileURL(path).href)).createApiClient;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Runs the response validators of a client through its public API. */
export async function responseChecker(files: Files) {
  const createApiClient = await loadClient(files);
  return async (operationId: string, body: unknown): Promise<boolean> => {
    const client = createApiClient({
      baseUrl: "https://example.test",
      fetch: async () => Response.json(body),
    });
    const result = await client[operationId]();
    if (!result.ok) expect(result.kind).toBe("decode");
    return result.ok;
  };
}
