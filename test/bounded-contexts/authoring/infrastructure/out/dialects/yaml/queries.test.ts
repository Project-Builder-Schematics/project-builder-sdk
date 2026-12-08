import { describe, it, expect } from "bun:test";
import { apply } from "./harness.ts";
import type { YamlNodeInfo } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/yaml/queries.ts";

const COMPOSE =
  "base: &base\n  image: node:20\napi:\n  <<: *base\n  # public entry point\n  port: !!str 8080 # http only\n";
const K8S = "kind: Service\n---\nkind: Deployment\n";

async function read(source: string, path: (string | number)[], options?: { document?: number }) {
  let result: YamlNodeInfo | undefined;
  const outcome = await apply(source, async (h) => {
    result = await h.getValue(path, options);
  });
  return { result, outcome };
}

describe("getValue (A-159)", () => {
  it.each([
    [["api", "port"], { value: "8080", tag: "!!str", comment: "public entry point", inlineComment: "http only", line: 6, column: 9 }],
    [["api", "image"], { value: "node:20", line: 2, column: 10 }],
    [["base"], { value: { image: "node:20" }, anchor: "base", line: 1, column: 7 }],
  ])("reads %p through merge keys with comments, anchor and tag", async (path, node) => {
    const { result, outcome } = await read(COMPOSE, path);
    expect(outcome.error).toBeUndefined();
    expect(result).toEqual(node as YamlNodeInfo);
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(COMPOSE);
  });

  it.each([
    [1, "Deployment"],
    [2, undefined],
  ])("reads document %p of a stream", async (document, expected) => {
    const { result, outcome } = await read(K8S, ["kind"], { document });
    expect(outcome.error).toBeUndefined();
    expect(result?.value).toBe(expected);
    expect(outcome.after).toBe(K8S);
  });

  it.each([
    ["", undefined],
    ["", { document: 0 }],
    ["# only a comment\n", undefined],
  ])("reads nothing from a file with no document: %p %p", async (source, options) => {
    const { result, outcome } = await read(source, ["kind"], options);
    expect(outcome.error).toBeUndefined();
    expect(result).toBeUndefined();
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(source);
  });

  it.each([
    ["a missing key", ["nope"]],
    ["an out-of-range index", ["list", 5]],
    ["a segment through a scalar", ["name", "x"]],
    ["an index through a mapping", ["name", 0]],
  ])("returns nothing for %s", async (_, path) => {
    const { result, outcome } = await read("name: a\nlist: [1]\n", path);
    expect(outcome.error).toBeUndefined();
    expect(result).toBeUndefined();
  });

  it("reads a path through an alias", async () => {
    const { result } = await read("a: &x\n  k: 1\nb: *x\n", ["b", "k"]);
    expect(result).toEqual({ value: 1, line: 2, column: 6 });
  });

  it("joins several comment lines with a newline", async () => {
    const { result } = await read("# one\n# two\nkey: v\n", ["key"]);
    expect(result?.comment).toBe("one\ntwo");
  });

  it("sees an op that moves a node after an earlier read of the same file", async () => {
    const results: (YamlNodeInfo | undefined)[] = [];
    const outcome = await apply("a: 1\nb: 2\n", async (h) => {
      results.push(await h.getValue(["b"]));
      results.push(await h.removeKey(["a"]).getValue(["b"]));
      results.push(await h.getValue(["a"]));
    });
    expect(results).toEqual([{ value: 2, line: 2, column: 4 }, { value: 2, line: 1, column: 4 }, undefined]);
    expect(outcome.content).toBe("b: 2\n");
  });

  it("reads a mapping of 30000 keys in time linear in its size", async () => {
    const source = Array.from({ length: 30000 }, (_, i) => `key${i}: value ${i}`).join("\n") + "\n";
    let result: YamlNodeInfo | undefined;
    const start = performance.now();
    const outcome = await apply(source, async (h) => {
      result = await h.getValue(["key29999"]);
    });
    const elapsed = performance.now() - start;
    expect(outcome.error).toBeUndefined();
    expect(result).toEqual({ value: "value 29999", line: 30000, column: 11 });
    expect(elapsed).toBeLessThan(2000);
  });

  it("sees the ops chained before it and commits them", async () => {
    let result: YamlNodeInfo | undefined;
    const outcome = await apply("a: 1\n", async (h) => {
      result = await h.setValue(["b"], 2).getValue(["b"]);
    });
    expect(result).toEqual({ value: 2, line: 2, column: 4 });
    expect(outcome.content).toBe("a: 1\nb: 2\n");
  });

  it.each([
    ["a non-integer index", ["a", 1.5]],
    ["a negative index", ["a", -1]],
  ])("rejects a malformed path: %s", async (_, path) => {
    const { outcome } = await read("a: 1\n", path as (string | number)[]);
    expect(outcome.error?.message.startsWith("dialect operation failed: ")).toBe(true);
    expect(outcome.modifies).toBe(0);
  });
});
