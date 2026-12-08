import { describe, it, expect } from "bun:test";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import * as json from "../../../../../../../src/dialects/json/index.ts";
import { makeSpyClient, collectModifies } from "../../../../../../support/spy-client.ts";

const TSCONFIG = `{
  // strict mode
  "compilerOptions": {
    "strict": true,
    "paths": { "@app/*": ["src/*"] }
  }
}`;

type Read = Awaited<ReturnType<ReturnType<typeof json.find>["getValue"]>>;

async function read(source: string, path: unknown, chain?: (h: ReturnType<typeof json.find>) => Pick<ReturnType<typeof json.find>, "getValue">) {
  const { client, emitted } = makeSpyClient({ "a.json": source });
  let value: Read;
  let error: Error | undefined;
  const run = defineFactory<void>(async () => {
    const handle = chain ? chain(json.find("a.json")) : json.find("a.json");
    value = await handle.getValue(path as never);
  });
  try {
    await run(undefined, { client });
  } catch (caught) {
    error = caught as Error;
  }
  return { value, error, modifies: collectModifies(emitted) };
}

describe("getValue (A-158)", () => {
  it("returns the value at a path with the position of its first character", async () => {
    const { value, error, modifies } = await read(TSCONFIG, ["compilerOptions", "paths"]);
    expect(error).toBeUndefined();
    expect(value).toEqual({ value: { "@app/*": ["src/*"] }, line: 5, column: 14 });
    expect(modifies).toHaveLength(0);
  });

  it.each([
    ["a missing key", ["compilerOptions", "target"]],
    ["a segment through a scalar", ["compilerOptions", "strict", "on"]],
    ["an index out of range", ["files", 0]],
    ["a number on an object", ["compilerOptions", 0]],
    ["a string on an array", ["files", "x"]],
  ])("returns nothing for %s", async (_, path) => {
    const { value, error, modifies } = await read('{ "compilerOptions": { "strict": true }, "files": [] }', path);
    expect(error).toBeUndefined();
    expect(value).toBeUndefined();
    expect(modifies).toHaveLength(0);
  });

  it("reads the whole document at the root path", async () => {
    expect((await read('\n[1, 2]\n', [])).value).toEqual({ value: [1, 2], line: 2, column: 1 });
  });

  it("tells a null value from a missing key", async () => {
    const source = '{ "a": null }';
    expect((await read(source, ["a"])).value).toEqual({ value: null, line: 1, column: 8 });
    expect((await read(source, ["b"])).value).toBeUndefined();
  });

  it("ignores comments and trailing commas", async () => {
    const source = '{\n  /* c */ "a": [1, // x\n 2,],\n}';
    expect((await read(source, ["a", 1])).value).toEqual({ value: 2, line: 3, column: 2 });
  });

  it("counts lines in a CRLF file", async () => {
    expect((await read('{\r\n  "a": {\r\n    "b": 1\r\n  }\r\n}', ["a", "b"])).value).toEqual({ value: 1, line: 3, column: 10 });
  });

  it("sees the ops chained before it, which are still committed", async () => {
    const { value, modifies } = await read('{ "a": 1 }', ["a"], (h) => h.setValue(["a"], 2));
    expect(value?.value).toBe(2);
    expect(modifies).toHaveLength(1);
  });

  it.each([[["a", 1.5]], [["a", -1]], ["a"], [[{}]]])("rejects the malformed path %p as the ops do", async (path) => {
    const { error, value, modifies } = await read('{ "a": [] }', path);
    expect(error?.message.startsWith("dialect operation failed: ")).toBe(true);
    expect(error?.message).toContain("a path must be an array of string keys and non-negative integer indices.");
    expect(value).toBeUndefined();
    expect(modifies).toHaveLength(0);
  });
});
