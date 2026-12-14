import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/ast.ts";
import { getDictEntries } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/queries.ts";
import { apply } from "./harness.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const read = (source: string) => json(getDictEntries(parse(source)));
const keys = (source: string) => read(source).map((entry) => entry.key.text);

describe("getDictEntries (A-260)", () => {
  it("returns each pair of a dict literal with its place, in source order", () => {
    const source = 'SETTINGS = {"password": "hunter2", "port": 5432}\n\n\ndef handler():\n    return {"api_key": "sk-live-1"}\n';
    expect(read(source)).toEqual([
      {
        key: { text: '"password"', constant: true, value: "password" },
        value: { text: '"hunter2"', constant: true, value: "hunter2", kind: "string" },
        line: 1,
        column: 13,
        container: { line: 1, column: 12 },
        target: "SETTINGS",
      },
      {
        key: { text: '"port"', constant: true, value: "port" },
        value: { text: "5432", constant: true, value: 5432, kind: "number" },
        line: 1,
        column: 36,
        container: { line: 1, column: 12 },
        target: "SETTINGS",
      },
      {
        key: { text: '"api_key"', constant: true, value: "api_key" },
        value: { text: '"sk-live-1"', constant: true, value: "sk-live-1", kind: "string" },
        line: 5,
        column: 13,
        container: { line: 5, column: 12 },
      },
    ]);
  });

  it("gives a pair that holds a dict its entry before the entries of the inner dict", () => {
    expect(keys('config = {"db": {"user": "u", "password": "p"}, "debug": True}\n')).toEqual(['"db"', '"user"', '"password"', '"debug"']);
  });

  it("gives an entry for each of a key written twice", () => {
    expect(read('d = {"a": 1, "a": 2}\n').map((entry) => entry.value.text)).toEqual(["1", "2"]);
  });

  it("gives no entry for a spread and keeps the pairs around it", () => {
    expect(read('merged = {"user": "u", **base, "password": "p"}\n').map((entry) => [entry.key.text, entry.column])).toEqual([['"user"', 11], ['"password"', 32]]);
  });

  it.each([["an empty dict", "d = {}\n"], ["a spread only", "d = {**a, **b}\n"], ["a set", 'd = {"a", "b"}\n'], ["a dict comprehension", "d = {n: n * n for n in range(3)}\n"], ["a dict() call", 'd = dict(password="x", user="u")\n'], ["a list of tuples", 'd = [("k", "v")]\n']])("gives no entry for %s", (_name, source) => {
    expect(read(source)).toEqual([]);
  });

  it("finds a dict in a decorator, a default value, an f-string and a comprehension element", () => {
    const source = '@route({"path": "/x"})\ndef view(opts={"timeout": 3}):\n    tag = f"{ {\'k\': 1}[\'k\'] }"\n    return [{"id": n} for n in opts]\n';
    expect(read(source).map((entry) => [entry.key.text, entry.line, entry.column, entry.container])).toEqual([
      ['"path"', 1, 9, { line: 1, column: 8 }],
      ['"timeout"', 2, 16, { line: 2, column: 15 }],
      ["'k'", 3, 16, { line: 3, column: 15 }],
      ['"id"', 4, 14, { line: 4, column: 13 }],
    ]);
  });

  it("finds a dict in a class body, a nested function and a block", () => {
    const source = 'class C:\n    A = {"a": 1}\n\n    def f(self):\n        if x:\n            return {"b": 2}\n';
    expect(read(source).map((entry) => [entry.key.text, entry.line])).toEqual([['"a"', 2], ['"b"', 6]]);
  });

  it("returns [] for a file with no dict", () => {
    expect(read("x = 1\n")).toEqual([]);
  });

  it("leaves the file as it is and is reachable on the handle", async () => {
    const outcome = await apply('d = {"k": "v"}\n', async (handle) => {
      expect(await handle.getDictEntries()).toHaveLength(1);
    });
    expect(outcome.error).toBeUndefined();
    expect(outcome.modifies).toBe(0);
  });
});

describe("getDictEntries key and value (A-261)", () => {
  it("gives an entry for a key of any kind, a name reading as what it resolves to", () => {
    const source = 'NAME = "token"\nd = {NAME: "x", 1: "n", None: 0, ("a", "b"): 1, make(): 2, b"k": 3, f"{NAME}": 4}\n';
    expect(read(source).map((entry) => [entry.key, entry.column])).toEqual([
      [{ text: "NAME", constant: true, value: "token" }, 6],
      [{ text: "1", constant: true, value: 1 }, 17],
      [{ text: "None", constant: true }, 25],
      [{ text: '("a", "b")', constant: false }, 34],
      [{ text: "make()", constant: false }, 49],
      [{ text: 'b"k"', constant: true, value: "k" }, 60],
      [{ text: 'f"{NAME}"', constant: true }, 69],
    ]);
  });

  it.each([
    ['"x" "y"', "string"],
    ['"a" + "b"', "string"],
    ['f"{u}"', "interpolated"],
    ['"n=%s" % n', "interpolated"],
    ['"a" + n', "concatenation"],
    ["-3", "number"],
    ["True", "boolean"],
    ["None", "null"],
    ["make()", "call"],
    ["(n)", "identifier"],
    ["ALG", "identifier"],
    ['b"x"', "other"],
    ["user.name", "other"],
    ["[1]", "other"],
    ['{"a": 1}', "other"],
  ])("classifies the value %s as %s from its syntax", (value, kind) => {
    const [entry] = read(`ALG = "md5"\nd = {"k": ${value}}\n`);
    expect<string | undefined>(entry?.value.kind).toBe(kind);
  });

  it("reads a value that is a name like any read value, with no resolved", () => {
    const [entry] = read('ALG = "md5"\nd = {"k": ALG}\n');
    expect(entry?.value).toEqual({ text: "ALG", constant: true, value: "md5", kind: "identifier" });
  });

  it("leaves value out of a read value that has none, never null", () => {
    const [entry] = read('d = {"k": make()}\n');
    expect(Object.keys(entry!.value)).toEqual(["text", "constant", "kind"]);
  });
});

describe("getDictEntries container and target (A-262)", () => {
  it("names the one target that receives the dict", () => {
    const source = 'a = {"k": 1}\nb: dict = {"k": 2}\nself.c = ({"k": 3})\ncfg["d"] = {"k": 4}\n';
    expect(read(source).map((entry) => [entry.target, entry.container])).toEqual([
      ["a", { line: 1, column: 5 }],
      ["b", { line: 2, column: 11 }],
      ["self.c", { line: 3, column: 11 }],
      ['cfg["d"]', { line: 4, column: 12 }],
    ]);
  });

  it("leaves target out when no single target receives the dict", () => {
    const source = 'e = f = {"k": 5}\ng, h = {"k": 6}\ni += {"k": 7}\n_ = {"k": 8}\nj = [{"k": 9}]\nrun({"k": 10})\nk = {"nested": {"k": 11}}\n';
    const entries = read(source);
    expect(entries.map((entry) => [entry.line, "target" in entry ? entry.target : undefined])).toEqual([
      [1, undefined],
      [2, undefined],
      [3, undefined],
      [4, undefined],
      [5, undefined],
      [6, undefined],
      [7, "k"],
      [7, undefined],
    ]);
    for (const entry of entries) expect("target" in entry && entry.target === undefined).toBe(false);
  });

  it("gives the pairs of one dict the same container", () => {
    const entries = read('d = {"a": 1, "b": 2}\n');
    expect(entries[0]?.container).toEqual(entries[1]!.container);
  });
});
