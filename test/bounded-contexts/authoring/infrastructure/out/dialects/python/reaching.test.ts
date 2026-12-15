import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/ast.ts";
import { calls } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/queries.ts";

// The first argument of the last `run(...)` call of the source.
const argument = (source: string) => calls(parse(source), "run").at(-1)!.args[0]!;
// The texts `reaching` lists for that argument, `undefined` when the field is left out (A-266).
const texts = (source: string) => argument(source).reaching?.map((value) => value.text);
const fn = (body: string, params = "c") => `def f(${params}):\n${body.replace(/^/gm, "    ")}\n`;

describe("reaching: every value that can reach a variable argument (A-266)", () => {
  it("lists every plain assignment before the call in source order, with the shape of resolved", () => {
    expect(argument(fn('q = "a"\nif c:\n    q = "b"\nrun(q)')).reaching).toEqual([
      { text: '"a"', constant: true, value: "a", kind: "string", line: 2, column: 5 },
      { text: '"b"', constant: true, value: "b", kind: "string", line: 4, column: 9 },
    ]);
    expect(texts(fn('q = "a"\nif c:\n    q = "b"\nelse:\n    q = make()\nrun(key=q)'))).toEqual(['"a"', '"b"', "make()"]);
  });

  it("keeps one element per assignment, the same value twice included", () => {
    expect(texts(fn("q = False\nif c:\n    q = False\nrun(q)"))).toEqual(["False", "False"]);
  });

  it("gives no element to a plain assignment after the call or to one whose right side holds the call", () => {
    expect(texts(fn('q = "a"\nif c:\n    q = "b"\nrun(q)\nq = "c"'))).toEqual(['"a"', '"b"']);
    expect(texts(fn('q = "a"\nif c:\n    q = run(q)\nrun(q)'))).toEqual(['"a"', "run(q)"]);
  });

  it("pairs chained and destructured assignments as getAssignments does", () => {
    expect(texts(fn('q = "a"\nif c:\n    q = r = "b"\n    q, s = "c", "d"\nrun(q)'))).toEqual(['"a"', '"b"', '"c"']);
  });

  it("is absent when resolved is present", () => {
    const arg = argument(fn('if c:\n    q = "b"\nq = "a"\nrun(q)'));
    expect(arg.resolved?.text).toBe('"a"');
    expect("reaching" in arg).toBe(false);
  });

  it("is left out, never partial, when any write is not a plain assignment", () => {
    for (const write of ['q += "b"', "for q in c:\n        pass", "print(q := make())", "del q", "*q, r = make()", "q: str", "import q", "with c as q:\n        pass"]) {
      expect(texts(fn(`q = "a"\nif c:\n    ${write}\n    q = "b"\nrun(q)`))).toBeUndefined();
    }
    expect(texts(fn('q = "a"\nif c:\n    q = "b"\nrun(q)\nq += "c"'))).toBeUndefined();
  });

  it("is left out when a loop around the call writes the name", () => {
    expect(texts(fn('q = "a"\nfor x in c:\n    run(q)\n    if x:\n        q = "b"'))).toBeUndefined();
  });

  it("is left out for a global or nonlocal name and for a parameter", () => {
    expect(texts(fn('global q\nq = "a"\nif c:\n    q = "b"\nrun(q)'))).toBeUndefined();
    expect(texts(fn('q = "a"\nif c:\n    q = "b"\ndef g():\n    nonlocal q\n    q = "c"\nrun(q)'))).toBeUndefined();
    expect(texts(fn('q = "a"\nif c:\n    q = "b"\nrun(q)', "q, c"))).toBeUndefined();
  });

  it("is left out when only blocks assign the name, in a function, a class or the module", () => {
    expect(texts(fn('if c:\n    q = "a"\nelse:\n    q = "b"\nrun(q)'))).toBeUndefined();
    expect(texts('class C:\n    if fast:\n        mode = "fast"\n    run(mode)\n')).toBeUndefined();
    expect(texts('if fast:\n    mode = "fast"\nrun(mode)\n')).toBeUndefined();
    expect(texts('mode = "safe"\nif fast:\n    mode = "fast"\nrun(mode)\n')).toEqual(['"safe"', '"fast"']);
  });

  it("is left out in a lambda or a comprehension", () => {
    expect(calls(parse('q = "a"\nif c:\n    q = "b"\nrun([run(q) for _ in c])\n'), "run")[1]!.args[0]!.reaching).toBeUndefined();
  });

  it("reads a call after an annotation without a value", () => {
    expect(argument(fn('q = "a"\nq: str\nrun(q)'))).toEqual({ text: "q", constant: false, kind: "identifier" });
  });
});
