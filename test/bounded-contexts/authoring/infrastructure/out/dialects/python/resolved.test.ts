import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/ast.ts";
import { calls } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/queries.ts";

// The `resolved` of each argument of each `run(...)` call, `undefined` when the field is left out (A-229).
const traces = (source: string) =>
  calls(parse(source), "run").map((entry) => entry.args.map((arg) => ("resolved" in arg ? (arg as { resolved: unknown }).resolved : undefined)));
const first = (source: string) => traces(source)[0]![0];
const settled = (text: string, line: number, column: number, extra: object = {}) => ({ text, constant: false, kind: "call", line, column, ...extra });

describe("resolved: the value a variable argument holds (A-229)", () => {
  it("gives the read value, the kind and the place of the last assignment", () => {
    expect(first('q = "a"\nrun(q)\n')).toEqual({ text: '"a"', constant: true, value: "a", kind: "string", line: 1, column: 1 });
    expect(first("def f(x):\n    q = g(x)\n    run(q)\n")).toEqual(settled("g(x)", 2, 5));
  });

  it("omits the field, never null, and keeps the other fields of the argument", () => {
    const [entry] = calls(parse("run(q)\n"), "run");
    expect(Object.keys(entry!.args[0]!)).toEqual(["text", "constant", "kind"]);
  });

  it("reads the value of the right side, not a name it holds, and stops after one step", () => {
    expect(first('w = "x"\nk = w\nrun(k)\n')).toEqual({ text: "w", constant: true, value: "x", kind: "identifier", line: 2, column: 1 });
  });

  it("resolves a keyword argument and an annotated assignment, not a name in parentheses", () => {
    expect(traces('q: str = "a"\nrun(key=q)\nrun((q))\n')).toEqual([[{ text: '"a"', constant: true, value: "a", kind: "string", line: 1, column: 1 }], [undefined]]);
  });

  it("takes the last assignment of the body, even after an earlier one in a block", () => {
    expect(first('def f(c):\n    if c:\n        q = "x"\n    q = "a"\n    run(q)\n')).toMatchObject({ text: '"a"', line: 4 });
  });

  it("ignores an assignment that is not a statement of the scope's own body", () => {
    for (const block of ["if c:", "for _ in c:", "while c:", "with c:", "try:", "match c:\n        case _:"]) {
      const body = block.startsWith("match") ? '            q = "a"\n            run(q)' : '        q = "a"\n        run(q)';
      expect(first(`def f(c):\n    ${block}\n${body}\n`)).toBeUndefined();
    }
    expect(first('def f(c):\n    if c:\n        q = "a"\n    run(q)\n')).toBeUndefined();
  });

  it.each([
    ["an assignment in a block", "if c:\n        q = 'b'"],
    ["an augmented assignment", "q += 'b'"],
    ["an assignment expression", "print(q := make())"],
    ["del", "del q"],
    ["a for target", "for q in c:\n        pass"],
    ["a with target", "with c as q:\n        pass"],
    ["an except target", "try:\n        pass\n    except E as q:\n        pass"],
    ["an import", "import q"],
    ["an aliased import", "from m import n as q"],
    ["a def", "def q():\n        pass"],
    ["a class", "class q:\n        pass"],
    ["a case capture", "match c:\n        case q:\n            pass"],
    ["a type statement", "type q = int"],
    ["a starred write", "r, *q = make()"],
    ["a nested tuple write", "(q, r), s = make()"],
  ])("leaves resolved out after %s between the assignment and the call", (_name, write) => {
    expect(first(`def f(c):\n    q = "a"\n    ${write}\n    run(q)\n`)).toBeUndefined();
  });

  it("still resolves when what comes between binds another name or mutates the value", () => {
    expect(first('def f(c):\n    q = []\n    r = 1\n    q.append(r)\n    for i in c:\n        pass\n    run(q)\n')).toMatchObject({ text: "[]", kind: "other", line: 2 });
    expect(first('def f(c):\n    q = "a"\n    z = [q for q in c]\n    run(q)\n')).toMatchObject({ text: '"a"' });
  });

  it("leaves resolved out when a loop that holds the call writes the name, before or after it", () => {
    expect(first('q = "a"\nwhile c:\n    run(q)\n    q = "b"\n')).toBeUndefined();
    expect(first('q = "a"\nfor i in c:\n    q = "b"\n    run(q)\n')).toBeUndefined();
    expect(first('q = "a"\nfor q in c:\n    run(q)\n')).toBeUndefined();
    expect(first('q = "a"\nfor i in c:\n    run(q)\n')).toMatchObject({ text: '"a"' });
  });

  it("does not count the write of an assignment whose right side holds the call", () => {
    expect(first('q = "a"\nq = run(q)\n')).toMatchObject({ text: '"a"', line: 1 });
    expect(first('q = "a"\nq += run(q)\n')).toMatchObject({ text: '"a"', line: 1 });
  });

  it("leaves resolved out for a global or nonlocal declaration of the name", () => {
    expect(first('def f():\n    global q\n    q = "a"\n    run(q)\n')).toBeUndefined();
    expect(first('def f():\n    q = "a"\n\n    def g():\n        nonlocal q\n        q = "b"\n    run(q)\n')).toBeUndefined();
    expect(first('q = "a"\n\n\ndef g():\n    global q\n    q = "b"\n\n\nrun(q)\n')).toBeUndefined();
  });

  it("settles a name only in the innermost scope", () => {
    expect(traces('a = "x"\n\n\ndef f(p):\n    b = "y"\n\n    def g():\n        run(a, b, p)\n')).toEqual([[undefined, undefined, undefined]]);
    expect(first('def f():\n    q = "a"\n    run(lambda: q)\n    run(q)\n')).toBeUndefined();
    expect(first('class C:\n    q = "a"\n    run(q)\n')).toMatchObject({ line: 2 });
    expect(first('class C:\n    q = "a"\n\n    def m(self):\n        run(q)\n')).toBeUndefined();
    expect(first('q = "a"\n\n\ndef m():\n    run(q)\n')).toBeUndefined();
  });

  it("reads a decorator, a default and a call in a comprehension in their own scope", () => {
    expect(first('q = "a"\n\n\n@run(q)\ndef f(): ...\n')).toMatchObject({ line: 1 });
    expect(first('def f(r):\n    q = "a"\n    return [run(q) for _ in r]\n')).toBeUndefined();
    expect(first('def f(r):\n    q = "a"\n    return (run(q) for _ in r)\n')).toBeUndefined();
  });

  it("gives each name of a destructuring what getAssignments pairs it with", () => {
    const source = 'a, b = 1, "x"\nc, d = make()\ne, *g = make()\n_ = "z"\nh = i = make()\nrun(a, b, c, d, e, g, _, h, i)\n';
    expect(traces(source)[0]).toEqual([
      { text: "1", constant: true, value: 1, kind: "number", line: 1, column: 1 },
      { text: '"x"', constant: true, value: "x", kind: "string", line: 1, column: 4 },
      settled("make()", 2, 1),
      settled("make()", 2, 4),
      settled("make()", 3, 1),
      undefined,
      undefined,
      settled("make()", 5, 1),
      settled("make()", 5, 5),
    ]);
  });
});
