import { describe, it, expect } from "bun:test";
import * as ts from "../../../../../../../src/dialects/typescript/index.ts";
import { parse, parseJs, print } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts";
import { assignments, calls, getImports } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/queries.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { makeSpyClient, collectModifies } from "../../../../../../support/spy-client.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe("resolution in JavaScript files (A-140)", () => {
  it("resolves a same-file const in a .js file as in a .ts file", () => {
    const source = 'const alg = "md5";\ncrypto.createHash(alg);\nconst o = { secure: false };\nres.cookie("n", v, o);\n';
    const lastArgs = (ast: Parameters<typeof calls>[0]) => calls(ast).map((call) => call.args.at(-1));
    expect(json(lastArgs(parseJs(source)))).toEqual(json(lastArgs(parse(source))));
    expect(calls(parseJs(source), "crypto.createHash")[0]!.args[0]).toEqual({ text: "alg", constant: true, value: "md5" });
  });
});

describe("calls (A-141)", () => {
  it("returns each call of the callee with its arguments", () => {
    const source = 'import jwt from "jsonwebtoken";\nconst opts = { algorithms: ["HS256"], ...extra };\njwt.verify(token, key, opts);\n';
    const found = calls(parse(source), "jwt.verify");
    expect(found).toEqual([
      {
        callee: "jwt.verify",
        line: 3,
        column: 1,
        args: [
          { text: "token", constant: false },
          { text: "key", constant: false },
          { text: "opts", constant: false, spread: true, properties: [{ name: "algorithms", text: '["HS256"]', constant: false }] },
        ],
      },
    ]);
    expect(json(found)).toEqual(found);
  });

  it("returns every call and new expression with no argument, the enclosing one first", () => {
    const source = 'const alg = "md5";\ncrypto.createHash(alg).update(data);\nnew Function("return 1");\n';
    expect(json(calls(parse(source)))).toEqual([
      { callee: "crypto.createHash(alg).update", line: 2, column: 1, args: [{ text: "data", constant: false }] },
      { callee: "crypto.createHash", line: 2, column: 1, args: [{ text: "alg", constant: true, value: "md5" }] },
      { callee: "Function", line: 3, column: 1, args: [{ text: '"return 1"', constant: true, value: "return 1" }] },
    ]);
  });

  it("reports a new expression without an argument list as having no args", () => {
    expect(calls(parse("new Foo;"), "Foo")).toEqual([{ callee: "Foo", line: 1, column: 1, args: [] }]);
  });

  it("finds the modules a CommonJS file loads", () => {
    const found = calls(parseJs('const fs = require("fs");'), "require");
    expect(found.map((c) => c.args[0])).toEqual([{ text: '"fs"', constant: true, value: "fs" }]);
  });

  it("returns [] when nothing matches", () => {
    expect(calls(parse("const x = 1;"), "jwt.verify")).toEqual([]);
  });

  it("reads numeric values and shorthand and quoted properties one level deep", () => {
    const source = 'const k = "a";\nconst o = { k, "q-r": 2, [k]: 3, n: { deep: 1 } };\nf(o, 7);\n';
    expect(json(calls(parse(source), "f")[0]!.args)).toEqual([
      {
        text: "o",
        constant: false,
        spread: false,
        properties: [
          { name: "k", text: "k", constant: true, value: "a" },
          { name: "q-r", text: "2", constant: true, value: 2 },
          { name: "n", text: "{ deep: 1 }", constant: false },
        ],
      },
      { text: "7", constant: true, value: 7 },
    ]);
  });
});

describe("constant (A-140)", () => {
  const SOURCE = 'const a = "x";\nlet b = "y";\nlet c = "z";\nc = read();\nconst o = { k: "v" };\nconst s = s + "x";\nf(ARG);\n';
  it.each([
    ['"x"', true],
    ["42", true],
    ["`a-${a}`", true],
    ['a + "b"', true],
    ["(a as string)", true],
    ["b", true],
    ["o.k", true],
    ["c", false],
    ["s", false],
    ["read()", false],
    ["`a-${read()}`", false],
  ])("%s -> %p", (argument, constant) => {
    expect(calls(parse(SOURCE.replace("ARG", argument)), "f")[0]!.args[0]!.constant).toBe(constant);
  });

  it("unwraps assertions, satisfies and non-null", () => {
    const source = 'const a = "x";\nf(<string>a, a satisfies string, a!, (a));\n';
    expect(calls(parse(source), "f")[0]!.args.map((v) => v.constant)).toEqual([true, true, true, true]);
  });

  it("treats a reassignment through any assignment operator as not constant", () => {
    expect(calls(parse('let a = "x";\na += "y";\nf(a);'), "f")[0]!.args[0]!.constant).toBe(false);
  });

  it("places a call in a file of 60000 calls in linear time, counting only \\n as a line break", () => {
    const source = `x;\r\r\n${"f(1);\n".repeat(60000)}`;
    const start = performance.now();
    const found = calls(parse(source), "f");
    expect(performance.now() - start).toBeLessThan(2000);
    expect(found.at(-1)).toMatchObject({ line: 60001, column: 1 });
  });

  it("sees a reassignment an edit added after an earlier query", () => {
    const ast = parse('let a = "x";\nf(a);\n');
    expect(calls(ast, "f")[0]!.args[0]!.constant).toBe(true);
    ast.addStatements("a = read();");
    expect(calls(ast, "f")[0]!.args[0]!.constant).toBe(false);
  });

  // Each variable used to rescan every assignment of the file: 2000 took seconds.
  it("reads a file with thousands of variables in linear time", () => {
    const source = Array.from({ length: 2000 }, (_, i) => `var v${i} = "s"; f(v${i}); w${i} = 1;`).join("\n");
    const start = performance.now();
    const found = calls(parse(source), "f");
    expect(performance.now() - start).toBeLessThan(1000);
    expect(found[1999]!.args[0]).toEqual({ text: "v1999", constant: true, value: "s" });
  });

  it("does not count the same constant twice as a cycle", () => {
    expect(calls(parse('const a = "x";\nf(a + a);'), "f")[0]!.args[0]!.constant).toBe(true);
  });

  it("is not constant for an unknown property or a spread-only source", () => {
    expect(calls(parse("const o = { ...x };\nf(o.k);"), "f")[0]!.args[0]!.constant).toBe(false);
  });
});

describe("assignments (A-142)", () => {
  it("returns each assignment to the property, whatever its operator", () => {
    const source = 'const safe = "<b>hi</b>";\nel.innerHTML = safe;\nel.innerHTML += input;\nel.outerHTML = input;\n';
    expect(json(assignments(parse(source), "innerHTML"))).toEqual([
      { target: "el.innerHTML", operator: "=", line: 2, column: 1, value: { text: "safe", constant: true, value: "<b>hi</b>" } },
      { target: "el.innerHTML", operator: "+=", line: 3, column: 1, value: { text: "input", constant: false } },
    ]);
  });

  it("ignores element access and returns [] when nothing matches", () => {
    expect(assignments(parse('el["innerHTML"] = x;'), "innerHTML")).toEqual([]);
  });
});

describe("getImports (A-143)", () => {
  it("returns each import declaration and its bindings", () => {
    const source = [
      'import jwt from "jsonwebtoken";',
      'import * as nodeCrypto from "node:crypto";',
      'import { createHash as hash, randomBytes } from "crypto";',
      'import type { Request } from "express";',
      'import "./polyfill";',
      "",
    ].join("\n");
    expect(json(getImports(parse(source)))).toEqual([
      { from: "jsonwebtoken", typeOnly: false, line: 1, column: 1, bindings: [{ kind: "default", name: "default", local: "jwt" }] },
      { from: "node:crypto", typeOnly: false, line: 2, column: 1, bindings: [{ kind: "namespace", name: "*", local: "nodeCrypto" }] },
      {
        from: "crypto",
        typeOnly: false,
        line: 3,
        column: 1,
        bindings: [
          { kind: "named", name: "createHash", local: "hash" },
          { kind: "named", name: "randomBytes", local: "randomBytes" },
        ],
      },
      { from: "express", typeOnly: true, line: 4, column: 1, bindings: [{ kind: "named", name: "Request", local: "Request" }] },
      { from: "./polyfill", typeOnly: false, line: 5, column: 1, bindings: [] },
    ]);
  });

  it("does not report a per-specifier type modifier and returns [] for no imports", () => {
    expect(getImports(parse('import { type A } from "a";'))[0]!.typeOnly).toBe(false);
    expect(getImports(parse("const x = 1;"))).toEqual([]);
  });
});

describe("queries through a handle", () => {
  async function run(path: string, source: string, chain: (h: ReturnType<typeof ts.find>) => PromiseLike<unknown>) {
    const { client, emitted } = makeSpyClient({ [path]: source });
    await defineFactory<void>(async () => {
      await chain(ts.find(path));
    })(undefined, { client });
    return { modifies: collectModifies(emitted).length, after: await client.read(path) };
  }

  it("ends the chain with the data and leaves the file unchanged", async () => {
    const source = 'const x = f(1);\n';
    let found: unknown;
    const out = await run("a.ts", source, async (h) => {
      found = await h.calls("f");
    });
    expect(found).toEqual([{ callee: "f", line: 1, column: 11, args: [{ text: "1", constant: true, value: 1 }] }]);
    expect(out.modifies).toBe(0);
    expect(out.after).toBe(source);
  });

  it("sees the ops chained before it and works on the .js family", async () => {
    let found: unknown;
    await run("a.js", "g();\n", async (h) => {
      found = await h.addImport("x", "y").calls("g");
    });
    expect(found).toEqual([{ callee: "g", line: 3, column: 1, args: [] }]);
  });

  it("does not mutate the AST", () => {
    const source = 'import a from "a";\nel.x = f(a);\n';
    const ast = parse(source);
    calls(ast);
    assignments(ast, "x");
    getImports(ast);
    expect(print(ast)).toBe(source);
  });
});

describe("the program behind a file", () => {
  it("holds the file alone, without the lib declarations, and still resolves a same-file const", () => {
    for (const ast of [parse('const alg = "md5";\ncrypto.createHash(alg);\n'), parseJs('const alg = "md5";\ncrypto.createHash(alg);\n')]) {
      expect(calls(ast, "crypto.createHash")[0]!.args[0]).toEqual({ text: "alg", constant: true, value: "md5" });
      expect(ast.getProject().getProgram().compilerObject.getSourceFiles().map((file) => file.fileName)).toEqual([ast.getFilePath()]);
    }
  });
});
