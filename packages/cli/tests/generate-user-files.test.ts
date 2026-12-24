import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { generateFiles, writeGenerated } from "../src/generate/generator";
import { returns, spec } from "./helpers/openapi-client";

const roots: string[] = [];
const files = generateFiles(spec({}, { "/a": returns("a", { type: "string" }) }));
const grouped = generateFiles(
  spec(
    {},
    {
      "/a": {
        get: { ...returns("a", { type: "string" }).get, "x-adapter-group": "users" },
      },
    },
  ),
);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function generated(initial = files) {
  const root = await mkdtemp(join(tmpdir(), "askr user files "));
  roots.push(root);
  const output = join(root, "client");
  await writeGenerated(output, initial, false);
  const add = async (name: string) => {
    await mkdir(dirname(join(output, name)), { recursive: true });
    await writeFile(join(output, name), "mine");
  };
  return { root, output, add };
}

describe("files that generation did not write", () => {
  it.each(["helpers.ts", "notes/todo.md", "groups/mine.ts"])("stops and keeps %s", async (name) => {
    const { root, output, add } = await generated(grouped);
    await add(name);

    await expect(writeGenerated(output, files, false)).rejects.toThrow(
      `did not write: ${name.startsWith("notes") ? "notes" : name}`,
    );
    expect(await readFile(join(output, name), "utf8")).toBe("mine");
    expect(await readFile(join(output, "api.ts"), "utf8")).toBe(grouped["api.ts"]);
    expect(await readdir(root)).toEqual(["client"]);
  });

  it("does not replace a file that has the name of a new group", async () => {
    const { output, add } = await generated();
    await add("groups/users.ts");

    await expect(writeGenerated(output, grouped, false)).rejects.toThrow(/groups/);
    expect(await readFile(join(output, "groups/users.ts"), "utf8")).toBe("mine");
  });

  it("still removes a group that an earlier run wrote", async () => {
    const { output } = await generated(grouped);
    await writeGenerated(output, files, false);
    expect(await readdir(output)).not.toContain("groups");
  });

  it("keeps .DS_Store and does not count it against --check", async () => {
    const { output, add } = await generated(grouped);
    await add(".DS_Store");
    await add("groups/.DS_Store");

    await writeGenerated(output, grouped, false);
    await expect(writeGenerated(output, grouped, true)).resolves.toBeUndefined();
    await writeGenerated(output, files, false);
    await expect(writeGenerated(output, files, true)).resolves.toBeUndefined();
    expect(await readFile(join(output, ".DS_Store"), "utf8")).toBe("mine");
    expect(await readFile(join(output, "groups/.DS_Store"), "utf8")).toBe("mine");
  });

  it.each([".DS_Store", "Thumbs.db", ".gitkeep", ".gitignore", ".gitattributes"])(
    "keeps %s through repeated runs, also where the groups are gone",
    async (name) => {
      const { output, add } = await generated(grouped);
      await add(name);
      await add(`groups/${name}`);
      await add(`cache/deep/${name}`);

      for (let run = 0; run < 2; run += 1) {
        await writeGenerated(output, files, false);
        await expect(writeGenerated(output, files, true)).resolves.toBeUndefined();
      }
      for (const kept of [name, `groups/${name}`, `cache/deep/${name}`])
        expect(await readFile(join(output, kept), "utf8")).toBe("mine");
    },
  );

  it("keeps empty folders, and --check ignores them", async () => {
    const { output } = await generated(grouped);
    for (const name of ["cache/deep", "groups/mine"])
      await mkdir(join(output, name), { recursive: true });

    await expect(writeGenerated(output, grouped, true)).resolves.toBeUndefined();
    await writeGenerated(output, files, false);
    await expect(writeGenerated(output, files, true)).resolves.toBeUndefined();
    expect(await readdir(join(output, "cache"))).toEqual(["deep"]);
    expect(await readdir(join(output, "groups"))).toEqual(["mine"]);
  });

  it("generates into a directory that holds only such files", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr user files "));
    roots.push(root);
    const output = join(root, "client");
    await mkdir(output);
    await writeFile(join(output, ".gitkeep"), "");

    await writeGenerated(output, files, false);
    expect(await readFile(join(output, ".gitkeep"), "utf8")).toBe("");
  });

  it("accepts unchanged groups when the manifest is damaged", async () => {
    const { output } = await generated(grouped);
    await writeFile(join(output, ".askr-generated.json"), "{oops");

    await writeGenerated(output, grouped, false);
    await expect(writeGenerated(output, grouped, true)).resolves.toBeUndefined();
  });
});
