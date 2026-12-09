// A-168: the limit bounds the live ASTs of a Session and never changes what an op sees.
import { describe, expect, it } from "bun:test";
import { pendingDirectives } from "../../../../../src/commons/index.ts";
import { cacheStateOf } from "../../../../../src/bounded-contexts/authoring/domain/entities/dialect-handle.ts";
import { runFactoryForTest } from "../../../../../src/testing/index.ts";
import * as typescript from "../../../../../src/dialects/typescript/index.ts";

type Limit = NonNullable<Parameters<typeof runFactoryForTest>[2]>["astCacheLimit"];

const paths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"];
const seed = Object.fromEntries(paths.map((path) => [path, `export const ${path[0]} = 1;\n`]));

async function run(astCacheLimit: Limit) {
  const seen: string[] = [];
  const result = await runFactoryForTest(
    async () => {
      const handles = paths.map((path) => typescript.find(path));
      for (let round = 0; round < 3; round += 1) {
        for (const [index, handle] of handles.entries()) {
          await handle.addImport(`n${round}`, `./m${index}`);
          seen.push(await handle.inspect((ast) => ast.getFullText()));
        }
      }
    },
    undefined,
    { seed, astCacheLimit }
  );
  expect(result.error).toBeUndefined();
  return { seen, tree: [...result.tree.entries()].sort(), reads: [...result.reads.entries()].sort() };
}

describe("the limit of the AST cache (A-168)", () => {
  it("shows every op the same text, and writes the same files, with any limit", async () => {
    const unbounded = await run("unbounded");
    for (const limit of [1, 2, 16] as const) {
      const bounded = await run(limit);
      expect(bounded.seen).toEqual(unbounded.seen);
      expect(bounded.tree).toEqual(unbounded.tree);
    }
  });

  it("reads each file from the engine once, however many times its AST was dropped", async () => {
    const { reads } = await run(1);
    expect(reads).toEqual(paths.map((path) => [path, 1]));
  });

  it("keeps the AST of a handle that still has a pending edit, past the limit", async () => {
    let state: { live: boolean; registered: boolean } | undefined;
    let pending: string[] = [];
    const result = await runFactoryForTest(
      async () => {
        const a = typescript.find("a.ts");
        const b = typescript.find("b.ts");
        a.addImport("x", "./x");
        await undefined;
        await b.addImport("y", "./y");
        pending = pendingDirectives().map((directive) => directive.path);
        state = cacheStateOf(a);
      },
      undefined,
      { seed, astCacheLimit: 1 }
    );
    expect(result.error).toBeUndefined();
    expect(pending).toContain("a.ts");
    expect(state).toEqual({ live: true, registered: true });
    expect(result.tree.get("a.ts")).toContain("./x");
  });

  it("holds at most the limit of live ASTs once edits are drained", async () => {
    let live = 0;
    const result = await runFactoryForTest(
      async () => {
        const handles = paths.map((path) => typescript.find(path));
        for (const handle of handles) await handle.inspect((ast) => ast.getFullText());
        live = handles.filter((handle) => cacheStateOf(handle)!.live).length;
      },
      undefined,
      { seed, astCacheLimit: 2 }
    );
    expect(result.error).toBeUndefined();
    expect(live).toBe(2);
  });
});
