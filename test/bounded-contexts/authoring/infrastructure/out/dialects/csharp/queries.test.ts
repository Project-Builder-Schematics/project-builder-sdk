import { describe, it, expect } from "bun:test";
import * as csharp from "../../../../../../../src/dialects/csharp/index.ts";
import { parse, print } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/csharp/ast.ts";
import { calls, getTypes, getUsings } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/csharp/queries.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import { makeSpyClient, collectModifies } from "../../../../../../support/spy-client.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe("calls (A-150, A-151)", () => {
  it("reports a value built only from constants as constant, and one that reads a property as not", () => {
    const source = ['const string Prefix = "api";', 'var a = Route($"{Prefix}/users");', 'var b = Route(Prefix + "/admin");', "var c = Route(Request.Path);", ""].join("\n");
    expect(json(calls(parse(source), "Route"))).toEqual([
      { callee: "Route", typeArguments: [], line: 2, column: 9, args: [{ text: '$"{Prefix}/users"', constant: true }] },
      { callee: "Route", typeArguments: [], line: 3, column: 9, args: [{ text: 'Prefix + "/admin"', constant: true }] },
      { callee: "Route", typeArguments: [], line: 4, column: 9, args: [{ text: "Request.Path", constant: false }] },
    ]);
  });

  it("returns every invocation and object creation with its arguments", () => {
    const source = [
      'const string Alg = "SHA1";',
      "var hash = MD5.Create();",
      "var h = HashAlgorithm.Create(Alg);",
      "var client = new HttpClient();",
      "services.AddScoped<IFoo, Foo>();",
      "",
    ].join("\n");
    expect(json(calls(parse(source)))).toEqual([
      { callee: "MD5.Create", typeArguments: [], line: 2, column: 12, args: [] },
      { callee: "HashAlgorithm.Create", typeArguments: [], line: 3, column: 9, args: [{ text: "Alg", constant: true, value: "SHA1" }] },
      { callee: "HttpClient", typeArguments: [], line: 4, column: 14, args: [] },
      { callee: "services.AddScoped", typeArguments: ["IFoo", "Foo"], line: 5, column: 1, args: [] },
    ]);
  });

  it("reads `this` and `base` passed as arguments, positional or named", () => {
    const source = "Raise(new Verified(this, id));\nInit(base, owner: this);\n";
    expect(json(calls(parse(source)).map((call) => call.args))).toEqual([
      [{ text: "new Verified(this, id)", constant: false }],
      [{ text: "this", constant: false }, { text: "id", constant: false }],
      [{ text: "base", constant: false }, { name: "owner", text: "this", constant: false }],
    ]);
  });

  it("filters by the callee as written and returns [] when none matches", () => {
    const source = "var a = MD5.Create();\nvar b = SHA1.Create();\n";
    expect(calls(parse(source), "MD5.Create")).toHaveLength(1);
    expect(calls(parse(source), "Nope")).toEqual([]);
    expect(calls(parse("class A {}\n"))).toEqual([]);
  });

  it("lists the enclosing expression before the ones inside it and adds name to a named argument", () => {
    const found = calls(parse("var a = Outer(Inner(1), x: 2);\n"));
    expect(json(found)).toEqual([
      {
        callee: "Outer",
        typeArguments: [],
        line: 1,
        column: 9,
        args: [
          { text: "Inner(1)", constant: false },
          { name: "x", text: "2", constant: true, value: 2 },
        ],
      },
      { callee: "Inner", typeArguments: [], line: 1, column: 15, args: [{ text: "1", constant: true, value: 1 }] },
    ]);
  });

  it("reads type arguments of an object creation and of a generic call without them in the callee", () => {
    const found = calls(parse("var a = new List<int>();\nvar b = Foo<A, B>(1);\n"));
    expect(json(found)).toMatchObject([
      { callee: "List", typeArguments: ["int"] },
      { callee: "Foo", typeArguments: ["A", "B"] },
    ]);
  });

  it("resolves a const local, a const field, a verbatim and a raw string, and decodes escapes", () => {
    const source = [
      'const string A = "x\\ty";',
      'const int N = 1_000;',
      "class C {",
      '    const string F = @"a""b";',
      '    void M() { Use(A, N, F, """raw""", "q\\u0041"); }',
      "}",
      "",
    ].join("\n");
    expect(json(calls(parse(source), "Use")[0]!.args)).toEqual([
      { text: "A", constant: true, value: "x\ty" },
      { text: "N", constant: true, value: 1000 },
      { text: "F", constant: true, value: 'a"b' },
      { text: '"""raw"""', constant: true, value: "raw" },
      { text: '"q\\u0041"', constant: true, value: "qA" },
    ]);
  });

  it("does not treat a non-const variable, a parameter, a call or a cycle as constant", () => {
    const source = ['var v = "x";', "const string Loop = Loop + \"a\";", "Use(v, Loop, Get(), $\"{v}\", \"a\" + v);", ""].join("\n");
    expect(calls(parse(source), "Use")[0]!.args.map((arg) => arg.constant)).toEqual([false, false, false, false, false]);
  });

  it("leaves the file as it is", () => {
    const source = "var a = MD5.Create();\n";
    const doc = parse(source);
    calls(doc);
    expect(print(doc)).toBe(source);
  });
});

describe("getUsings (A-152)", () => {
  it("returns each directive with its kind", () => {
    const source = ["global using System;", "using System.Text;", "using static System.Math;", "using Json = System.Text.Json;", "", "namespace App;", ""].join("\n");
    expect(json(getUsings(parse(source)))).toEqual([
      { namespace: "System", global: true, static: false, line: 1, column: 1 },
      { namespace: "System.Text", global: false, static: false, line: 2, column: 1 },
      { namespace: "System.Math", global: false, static: true, line: 3, column: 1 },
      { namespace: "System.Text.Json", alias: "Json", global: false, static: false, line: 4, column: 1 },
    ]);
  });

  it("reads a directive inside a block namespace and returns [] when there is none", () => {
    expect(json(getUsings(parse("namespace A\n{\n    using System;\n}\n")))).toEqual([{ namespace: "System", global: false, static: false, line: 3, column: 5 }]);
    expect(getUsings(parse("class A {}\n"))).toEqual([]);
  });
});

describe("getTypes (A-153)", () => {
  it("returns a controller with its attributes, bases, parameters and members", () => {
    const source = [
      "namespace App.Controllers;",
      "",
      "[ApiController]",
      '[Authorize(Roles = "Admin")]',
      "public class UsersController(IUserService users) : ControllerBase, IDisposable",
      "{",
      "    private readonly ILogger _log;",
      "",
      '    [HttpGet("{id}")]',
      "    [AllowAnonymous]",
      "    public async Task<User> Get(int id) => await users.Find(id);",
      "",
      "    public void Dispose() { }",
      "}",
      "",
    ].join("\n");
    expect(json(getTypes(parse(source)))).toEqual([
      {
        name: "UsersController",
        kind: "class",
        modifiers: ["public"],
        line: 5,
        column: 14,
        attributes: ["ApiController", 'Authorize(Roles = "Admin")'],
        bases: ["ControllerBase", "IDisposable"],
        parameters: [{ name: "users", type: "IUserService" }],
        members: [
          { name: "_log", kind: "field", type: "ILogger", modifiers: ["private", "readonly"], attributes: [], line: 7, column: 30 },
          { name: "Get", kind: "method", type: "Task<User>", modifiers: ["public", "async"], attributes: ['HttpGet("{id}")', "AllowAnonymous"], line: 11, column: 29 },
          { name: "Dispose", kind: "method", type: "void", modifiers: ["public"], attributes: [], line: 13, column: 17 },
        ],
      },
    ]);
  });

  it("reads every member kind, one entry per variable, and leaves out types nested in a type", () => {
    const source = [
      "public struct S",
      "{",
      "    public int A, B;",
      "    public int P { get; set; }",
      "    public event Action E;",
      "    public S(int a) { }",
      "    public int this[int i] => i;",
      "    public static S operator +(S a, S b) => a;",
      "    public class Inner { }",
      "}",
      "interface I { void M(); }",
      "record R;",
      "",
    ].join("\n");
    const [s, i, r] = getTypes(parse(source));
    expect(s!.kind).toBe("struct");
    expect(s!.members.map((m) => [m.name, m.kind, m.type])).toEqual([
      ["A", "field", "int"],
      ["B", "field", "int"],
      ["P", "property", "int"],
      ["E", "event", "Action"],
      ["S", "constructor", undefined],
      ["this", "indexer", "int"],
      ["operator+", "operator", "S"],
      ["Inner", "type", undefined],
    ]);
    expect(s!.members.find((m) => m.name === "Inner")).not.toHaveProperty("type");
    expect([i!.kind, i!.members.map((m) => m.name)]).toEqual(["interface", ["M"]]);
    expect([r!.kind, r!.parameters, r!.bases]).toEqual(["record", [], []]);
    expect(getTypes(parse("using System;\n"))).toEqual([]);
  });

  it("reads each part of a partial type and a type inside a block namespace", () => {
    const found = getTypes(parse("namespace N\n{\n    partial class P { }\n    partial class P { }\n}\n"));
    expect(found.map((t) => [t.name, t.modifiers, t.line])).toEqual([
      ["P", ["partial"], 3],
      ["P", ["partial"], 4],
    ]);
  });
});

describe("the queries on a handle", () => {
  it("end the chain with the data and leave the file unchanged", async () => {
    const source = "using System;\nvar a = MD5.Create();\n";
    const { client, emitted } = makeSpyClient({ "a.cs": source });
    let found: unknown;
    await defineFactory<void>(async () => {
      found = await csharp.find("a.cs").calls("MD5.Create");
    })(undefined, { client });
    expect(found).toEqual([{ callee: "MD5.Create", typeArguments: [], line: 2, column: 9, args: [] }]);
    expect(collectModifies(emitted).length).toBe(0);
    expect(await client.read("a.cs")).toBe(source);
  });

  it("see the ops chained before them", async () => {
    const { client } = makeSpyClient({ "a.cs": "public class A\n{\n}\n" });
    let found: unknown;
    await defineFactory<void>(async () => {
      found = await csharp.find("a.cs").addUsing("System.Text").getUsings();
    })(undefined, { client });
    expect(found).toMatchObject([{ namespace: "System.Text" }]);
  });
});
