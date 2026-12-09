// A-168: a Session keeps at most the limit of live ASTs and drops the least recently used droppable one.
import { describe, expect, it } from "bun:test";
import { AstCache, defaultAstCacheLimit } from "../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";

type CachedAst = Parameters<AstCache["use"]>[0];

function entry(name: string, dropped: string[], droppable = true): CachedAst {
  return { droppable: () => droppable, drop: () => void dropped.push(name) };
}

describe("AstCache (A-168)", () => {
  it("drops the least recently used entry past the limit", () => {
    const dropped: string[] = [];
    const [a, b, c] = [entry("a", dropped), entry("b", dropped), entry("c", dropped)];
    const cache = new AstCache(2);
    cache.use(a);
    cache.use(b);
    cache.use(a);
    cache.use(c);
    expect(dropped).toEqual(["b"]);
  });

  it("never drops an entry that is not droppable, even past the limit", () => {
    const dropped: string[] = [];
    const [a, b, c] = [entry("a", dropped, false), entry("b", dropped), entry("c", dropped)];
    const cache = new AstCache(1);
    cache.use(a);
    cache.use(b);
    expect(dropped).toEqual([]);
    cache.use(c);
    expect(dropped).toEqual(["b"]);
  });

  it("never drops the entry being used", () => {
    const dropped: string[] = [];
    const cache = new AstCache(1);
    cache.use(entry("a", dropped));
    expect(dropped).toEqual([]);
  });

  it("drops nothing when unbounded", () => {
    const dropped: string[] = [];
    const cache = new AstCache("unbounded");
    for (const name of ["a", "b", "c", "d"]) cache.use(entry(name, dropped));
    expect(dropped).toEqual([]);
  });

  it("defaults to 16 for evaluation and unbounded for every other role", () => {
    expect(defaultAstCacheLimit("evaluation")).toBe(16);
    for (const role of ["generator", "setup", "teardown", undefined]) expect(defaultAstCacheLimit(role)).toBe("unbounded");
  });
});
