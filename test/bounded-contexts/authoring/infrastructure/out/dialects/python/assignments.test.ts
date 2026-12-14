import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/ast.ts";
import { getAssignments } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/queries.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const read = (source: string) => json(getAssignments(parse(source)));
const values = (source: string) => read(source).map((entry) => entry.value);

describe("getAssignments (A-216)", () => {
  it("returns variables, attributes and string keys with their place, in the order of a walk", () => {
    const source = 'import os\nx = 1\ny: str = "a"\n\n\nclass C:\n    def __init__(self):\n        self.password = "hunter2"\n        self.a.b = None\nconfig["api_key"] = "k"\n';
    expect(read(source)).toEqual([
      { kind: "variable", target: "x", name: "x", line: 2, column: 1, value: { kind: "number", text: "1" } },
      { kind: "variable", target: "y", name: "y", line: 3, column: 1, value: { kind: "string", text: '"a"', string: "a" } },
      { kind: "attribute", target: "self.password", name: "password", line: 8, column: 9, value: { kind: "string", text: '"hunter2"', string: "hunter2" } },
      { kind: "attribute", target: "self.a.b", name: "b", line: 9, column: 9, value: { kind: "null", text: "None" } },
      { kind: "key", target: 'config["api_key"]', name: "api_key", line: 10, column: 1, value: { kind: "string", text: '"k"', string: "k" } },
    ]);
  });

  it.each([
    ['"x"', { kind: "string", string: "x" }],
    ['"x" "y"', { kind: "string", string: "xy" }],
    ['f"plain"', { kind: "string", string: "plain" }],
    ['"a" + "b" + "c"', { kind: "string", string: "abc" }],
    ['("a") + ("b")', { kind: "string", string: "ab" }],
    ['f"{user}"', { kind: "interpolated" }],
    ['"a" f"{u}"', { kind: "interpolated" }],
    ['"n=%s" % n', { kind: "interpolated" }],
    ['"a" + n', { kind: "concatenation" }],
    ['n + "a"', { kind: "concatenation" }],
    ['"a" + f"{u}"', { kind: "concatenation" }],
    ["3", { kind: "number" }],
    ["-3.5", { kind: "number" }],
    ["2j", { kind: "number" }],
    ["True", { kind: "boolean" }],
    ["None", { kind: "null" }],
    ["make()", { kind: "call" }],
    ['"n={}".format(n)', { kind: "call" }],
    ["other", { kind: "identifier" }],
    ['b"x"', { kind: "other" }],
    ["a.b", { kind: "other" }],
    ["a[0]", { kind: "other" }],
    ["[1]", { kind: "other" }],
    ["{}", { kind: "other" }],
    ["lambda: 1", { kind: "other" }],
    ["a if b else c", { kind: "other" }],
    ["a * 2", { kind: "other" }],
    ["not a", { kind: "other" }],
    ["b'x' % y", { kind: "other" }],
  ])("classifies %s from its syntax", (right, expected) => {
    const [entry] = values(`v = ${right}\n`);
    expect(entry).toMatchObject(expected);
    expect(Object.keys(entry as object)).toEqual(expected.kind === "string" ? ["kind", "text", "string"] : ["kind", "text"]);
  });

  it("ignores the parentheses around the right side and gives the expression they wrap as text", () => {
    expect(values('n = ("y")\n')).toEqual([{ kind: "string", text: '"y"', string: "y" }]);
  });

  it("gives one entry for each target of a chained assignment, with the same value", () => {
    expect(read('a = b = "x"\n').map(({ name, column }) => [name, column])).toEqual([["a", 1], ["b", 5]]);
    expect(new Set(values('a = b = "x"\n').map((value) => JSON.stringify(value))).size).toBe(1);
  });

  it("gives each name of a destructuring its element when the counts match, else the whole right side", () => {
    expect(read('a, b = 1, "x"\n[c, d] = 1, 2\ne, f = g()\nh, i = (1, 2, 3)\nj, _ = k()\n').map(({ name, column, value }) => [name, column, value.text])).toEqual([
      ["a", 1, "1"],
      ["b", 4, '"x"'],
      ["c", 2, "1"],
      ["d", 5, "2"],
      ["e", 1, "g()"],
      ["f", 4, "g()"],
      ["h", 1, "(1, 2, 3)"],
      ["i", 4, "(1, 2, 3)"],
      ["j", 1, "k()"],
    ]);
  });

  it("gives no entry for a starred name or a name nested in an inner tuple", () => {
    expect(read("a, *b = f()\nc, (d, e) = g()\n").map(({ name }) => name)).toEqual(["a", "c"]);
  });

  it.each([
    "n += 1",
    "_ = f()",
    "z: int",
    "d[0] = 1",
    "d[k] = 1",
    'd[f"{k}"] = 1',
    'd["a", "b"] = 1',
    'd[b"k"] = 1',
    "for i in range(3):\n    pass",
    "with open(p) as fh:\n    pass",
    "try:\n    pass\nexcept E as e:\n    pass",
    "if (w := f()):\n    pass",
    "ys = [q for q in xs]",
    "def g(p=1):\n    pass",
    "f(k=1)",
    "type T = int",
  ])("returns no entry for %j", (source) => {
    const entries = read(`${source}\n`).filter((entry) => !["ys"].includes(entry.name));
    expect(entries).toEqual([]);
  });

  it("reads an assignment inside a function, a block and a lambda-free nested scope", () => {
    expect(read("def f():\n    if x:\n        y = 1\n").map(({ name, line }) => [name, line])).toEqual([["y", 3]]);
  });

  it("decodes a key and reads a raw one as written", () => {
    expect(read('c["a\\x41"] = 1\nc[r"a\\n"] = 2\n').map(({ name }) => name)).toEqual(["aA", "a\\n"]);
  });

  it("returns [] when nothing matches", () => {
    expect(read("x += 1\n")).toEqual([]);
  });
});
