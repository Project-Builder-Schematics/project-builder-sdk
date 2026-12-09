// A-169 to A-172: `.types()` answers from one program built from the workspace tsconfig, reading
// only through the tree.
import { describe, expect, it } from "bun:test";
import * as ts from "../../../../../../../src/dialects/typescript/index.ts";
import { runFactoryForTest } from "../../../../../../../src/testing/index.ts";

const requires = { typescript: ["types"] };

async function viewOf(seed: Record<string, string>, path = "a.ts", options: { dialectSettings?: NonNullable<Parameters<typeof runFactoryForTest>[2]>["dialectSettings"] } = {}) {
  let view: ts.TypeView | undefined;
  const result = await runFactoryForTest(
    async () => {
      view = await ts.find(path).types();
    },
    {},
    { seed, requires, ...options }
  );
  if (result.error !== undefined) throw result.error;
  return view!;
}

describe("the type view of a file", () => {
  it("prints the type of every top-level name, declared or imported", async () => {
    const view = await viewOf({
      "tsconfig.json": "{}",
      "a.ts": "import { b } from './b';\nexport const a = b + 1;\nexport interface Row { id: number }\nexport function id<T>(x: T): T { return x; }\n",
      "b.ts": "export const b: number = 1;\n",
    });
    expect(view).toEqual({ path: "a.ts", types: { b: "number", a: "number", Row: "Row", id: "<T>(x: T) => T" } });
  });

  it("takes the compiler options from the tsconfig the setting names, following extends", async () => {
    const seed = {
      "config/base.json": '{ "compilerOptions": { "strict": true } }',
      "config/tsconfig.app.json": '{ "extends": "./base.json", "include": ["../src"] }',
      "src/a.ts": "export let unset = null;\n",
    };
    const view = await viewOf(seed, "src/a.ts", { dialectSettings: { workspace: { typescript: { tsconfig: "config/tsconfig.app.json" } } } });
    expect(view.types.unset).toBe("null");
  });

  it("ignores a per-path override of the tsconfig setting", async () => {
    const seed = { "tsconfig.json": "{}", "other.json": "{}", "a.ts": "export const a: number = 1;\n" };
    const view = await viewOf(seed, "a.ts", { dialectSettings: { overrides: [{ files: ["a.ts"], dialects: { typescript: { tsconfig: "missing.json" } } }] } });
    expect(view.types.a).toBe("number");
  });

  it("includes the automatic @types packages", async () => {
    const view = await viewOf({
      "tsconfig.json": "{}",
      "node_modules/@types/glob-thing/package.json": '{ "name": "@types/glob-thing", "types": "index.d.ts" }',
      "node_modules/@types/glob-thing/index.d.ts": "declare const GLOBAL_THING: string;\n",
      "a.ts": "export const a = GLOBAL_THING;\n",
    });
    expect(view.types.a).toBe("string");
  });

  it("refuses a file the tsconfig leaves out", async () => {
    await expect(viewOf({ "tsconfig.json": '{ "include": ["src"] }', "src/a.ts": "export const a: number = 1;\n", "other.ts": "export const o = 1;\n" }, "other.ts")).rejects.toThrow(
      "is not part of the type-aware program"
    );
  });

  it("describes the files the Run staged as they were when it started", async () => {
    let view: ts.TypeView | undefined;
    const result = await runFactoryForTest(
      async () => {
        await ts.find("b.ts").replaceContent("export const b = 'changed';\n");
        await ts.find("c.ts").read();
        view = await ts.find("a.ts").types();
      },
      {},
      { seed: { "tsconfig.json": "{}", "a.ts": "import { b } from './b';\nexport const a = b;\n", "b.ts": "export const b: number = 1;\n", "c.ts": "" }, requires }
    );
    expect(result.error).toBeUndefined();
    expect(view?.types.a).toBe("number");
  });
});
