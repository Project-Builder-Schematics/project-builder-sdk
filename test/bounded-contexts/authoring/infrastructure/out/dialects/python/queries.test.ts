import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/ast.ts";
import type { AssignmentValueKind } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/queries.ts";
import { calls, getAssignments, getDefinitions, getImports } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/queries.ts";
import { defineFactory } from "../../../../../../../src/bounded-contexts/authoring/application/usecases/run-factory/context.ts";
import * as python from "../../../../../../../src/dialects/python/index.ts";
import { makeSpyClient } from "../../../../../../support/spy-client.ts";
import { apply } from "./harness.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
// The read value (A-182) of the first argument; its `kind` is pinned by A-220 and its `resolved` by A-229.
const firstArg = (source: string) => {
  const { kind: _kind, resolved: _resolved, ...read } = json(calls(parse(source), "f")[0]!.args[0]!);
  return read;
};

describe("find and parsing (A-175)", () => {
  it.each(["a.pyw", "a.py.txt", ".py", ".pyi"])("rejects %s before any query runs", async (path) => {
    const outcome = await apply("x = 1\n", (h) => h.getImports(), path);
    expect(outcome.error).toBeInstanceOf(Error);
    expect(outcome.after).toBe("x = 1\n");
  });

  it("reads a .pyi stub file as a .py file (A-228)", async () => {
    const stub = "from typing import overload\n\n@overload\ndef parse(x: int) -> int: ...\n@overload\ndef parse(x: str) -> str: ...\n";
    let names: string[] = [];
    const outcome = await apply(stub, async (h) => {
      names = (await h.getDefinitions()).map((entry) => entry.name);
    }, "client.pyi");
    expect(outcome.error).toBeUndefined();
    expect(names).toEqual(["parse", "parse"]);
    expect(outcome.after).toBe(stub);
  });

  it("refuses a file that is not valid Python, naming the path, and leaves it as it is", async () => {
    const source = "def f(:\n    pass\n";
    const outcome = await apply(source, (h) => h.getImports());
    expect(outcome.error!.message).toContain('could not parse "a.py"');
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(source);
  });

  it("reads a file with an undefined name and an unresolved import", async () => {
    const outcome = await apply("from nowhere import thing\nprint(missing)\n", (h) => h.calls());
    expect(outcome.error).toBeUndefined();
  });
});

describe("read values (A-182)", () => {
  const PRELUDE = 'ALG = "md5"\nmode = "a"\nmode = "b"\n';

  it.each([
    ['"x"', true],
    ["42", true],
    ["True", true],
    ["None", true],
    ['f"{ALG}-x"', true],
    ['ALG + "x"', true],
    ["(ALG)", true],
    ['"a" "b"', true],
    ["mode", false],
    ["read()", false],
    ['f"{read()}"', false],
    ["user.name", false],
    ['ALG * 2', false],
  ])("f(%s) is constant: %s", (argument, constant) => {
    expect(firstArg(`${PRELUDE}f(${argument})\n`).constant).toBe(constant as boolean);
  });

  it.each([
    ["def g(x):\n    return x\nx = 1\nf(x)\n", "a parameter"],
    ["x = 1\nfor x in xs:\n    pass\nf(x)\n", "a loop target"],
    ["x = 1\nx += 1\nf(x)\n", "an augmented assignment"],
    ["x = 1\nimport x\nf(x)\n", "an import"],
    ["x = 1\ndef x():\n    pass\nf(x)\n", "a definition"],
    ["x = 1\nif (x := 2):\n    pass\nf(x)\n", "a walrus"],
    ["x = 1\nwith open(p) as x:\n    pass\nf(x)\n", "a with target"],
    ["x = 1\na, x = 2, 3\nf(x)\n", "a destructuring assignment"],
    ["x = 1\ng = lambda x: x\nf(x)\n", "a lambda parameter"],
  ])("a name bound twice does not resolve (%#: %s)", (source) => {
    expect(firstArg(source)).toEqual({ text: "x", constant: false });
  });

  it("a value that leads back to itself is not constant", () => {
    expect(firstArg("a = b\nb = a\nf(a)\n")).toEqual({ text: "a", constant: false });
  });

  it("follows a chain of single assignments and keeps the value of the last literal", () => {
    expect(firstArg('A = "k"\nB = A\nf(B)\n')).toEqual({ text: "B", constant: true, value: "k" });
  });

  it.each([
    ['"\\x41\\n\\t\\\\"', "A\n\t\\"],
    ['r"\\d+"', "\\d+"],
    ["'''multi\nline'''", "multi\nline"],
    ['"\\u00e9"', "é"],
    ['b"\\u00e9"', "\\u00e9"],
    ['"\\101"', "A"],
    ['"\\d"', "\\d"],
    ['f"{{x}}"', "{x}"],
    ['"a" \'b\'', "ab"],
  ])("decodes the string %s", (literal, value) => {
    expect(firstArg(`f(${literal})\n`).value).toBe(value);
  });

  it.each([
    ["0x1F", 31],
    ["0o17", 15],
    ["0b101", 5],
    ["1_000", 1000],
    ["2.5", 2.5],
    ["1e3", 1000],
  ])("reads the number %s", (literal, value) => {
    expect(firstArg(`f(${literal})\n`)).toEqual({ text: literal, constant: true, value });
  });

  it("a complex number is constant and has no value", () => {
    expect(firstArg("f(2j)\n")).toEqual({ text: "2j", constant: true });
  });
});

describe("calls (A-183)", () => {
  it("returns every call with its arguments, keyword and unpacked ones included", () => {
    const source = 'import hashlib\nALG = "md5"\nh = hashlib.new(ALG)\nd = hashlib.md5(b"x", usedforsecurity=False)\nrequests.get(url, verify=False, **opts)\n';
    expect(json(calls(parse(source)))).toEqual([
      { callee: "hashlib.new", line: 3, column: 5, args: [{ text: "ALG", constant: true, value: "md5", kind: "identifier", resolved: { text: '"md5"', constant: true, value: "md5", kind: "string", line: 2, column: 1 } }], kind: "method", name: "new", receiver: "hashlib", qualified: "hashlib.new" },
      {
        callee: "hashlib.md5",
        line: 4,
        column: 5,
        args: [
          { text: 'b"x"', constant: true, value: "x", kind: "other" },
          { name: "usedforsecurity", text: "False", constant: true, kind: "boolean" },
        ],
        kind: "method",
        name: "md5",
        receiver: "hashlib",
        qualified: "hashlib.md5",
      },
      {
        callee: "requests.get",
        line: 5,
        column: 1,
        args: [
          { text: "url", constant: false, kind: "identifier" },
          { name: "verify", text: "False", constant: true, kind: "boolean" },
          { text: "**opts", constant: false, kind: "other" },
        ],
        kind: "method",
        name: "get",
        receiver: "requests",
      },
    ]);
  });

  it("filters by the callee as written, lists an enclosing call first, and finds decorator calls", () => {
    const source = '@app.get("/x")\ndef h():\n    return run(run(1))\n\nuser = User(name="a")\n';
    expect(json(calls(parse(source)).map(({ callee, line, column }) => ({ callee, line, column })))).toEqual([
      { callee: "app.get", line: 1, column: 2 },
      { callee: "run", line: 3, column: 12 },
      { callee: "run", line: 3, column: 16 },
      { callee: "User", line: 5, column: 8 },
    ]);
    expect(json(calls(parse(source), "User"))).toEqual([{ callee: "User", line: 5, column: 8, args: [{ name: "name", text: '"a"', constant: true, value: "a", kind: "string" }], kind: "function", name: "User" }]);
  });

  it("reports *args, skips comments and reads a generator argument", () => {
    expect(json(calls(parse("f(*args,  # spread\n  1)\ng(x for x in xs)\n")).map((call) => call.args))).toEqual([
      [{ text: "*args", constant: false, kind: "other" }, { text: "1", constant: true, value: 1, kind: "number" }],
      [{ text: "(x for x in xs)", constant: false, kind: "other" }],
    ]);
  });

  it("returns [] when nothing matches", () => {
    expect(calls(parse("x = 1\n"), "hashlib.md5")).toEqual([]);
  });
});

describe("getImports (A-184)", () => {
  it("returns each import with its module, level and bindings, nested ones included", () => {
    const source = [
      "from __future__ import annotations",
      "import os, numpy as np",
      "import os.path",
      "from .models import User as U, Order",
      "from .. import settings",
      "from app.db import *",
      "",
      "def f():",
      "    import json",
      "",
    ].join("\n");
    expect(json(getImports(parse(source)))).toEqual([
      { kind: "from", module: "__future__", level: 0, wildcard: false, line: 1, column: 1, bindings: [{ name: "annotations", local: "annotations" }] },
      { kind: "import", module: "os", level: 0, wildcard: false, line: 2, column: 1, bindings: [{ name: "os", local: "os" }] },
      { kind: "import", module: "numpy", level: 0, wildcard: false, line: 2, column: 1, bindings: [{ name: "numpy", local: "np" }] },
      { kind: "import", module: "os.path", level: 0, wildcard: false, line: 3, column: 1, bindings: [{ name: "os.path", local: "os" }] },
      {
        kind: "from",
        module: "models",
        level: 1,
        wildcard: false,
        line: 4,
        column: 1,
        bindings: [
          { name: "User", local: "U" },
          { name: "Order", local: "Order" },
        ],
      },
      { kind: "from", module: "", level: 2, wildcard: false, line: 5, column: 1, bindings: [{ name: "settings", local: "settings" }] },
      { kind: "from", module: "app.db", level: 0, wildcard: true, line: 6, column: 1, bindings: [] },
      { kind: "import", module: "json", level: 0, wildcard: false, line: 9, column: 5, bindings: [{ name: "json", local: "json" }] },
    ]);
  });

  it("reads a parenthesized list over several lines, an alias of a dotted module and an import inside try", () => {
    const source = "try:\n    import a.b.c as d\nexcept ImportError:\n    pass\nfrom ...pkg.sub import (\n    x,\n    y as z,\n)\n";
    expect(json(getImports(parse(source)))).toEqual([
      { kind: "import", module: "a.b.c", level: 0, wildcard: false, line: 2, column: 5, bindings: [{ name: "a.b.c", local: "d" }] },
      {
        kind: "from",
        module: "pkg.sub",
        level: 3,
        wildcard: false,
        line: 5,
        column: 1,
        bindings: [
          { name: "x", local: "x" },
          { name: "y", local: "z" },
        ],
      },
    ]);
  });

  it("returns [] for a file with no import", () => {
    expect(getImports(parse("x = 1\n"))).toEqual([]);
  });
});

describe("getDefinitions (A-185)", () => {
  it("returns a route function and a class with its bases and methods", () => {
    const source = [
      "from fastapi import APIRouter",
      "",
      "router = APIRouter()",
      "",
      "",
      '@router.get("/users/{id}")',
      "async def get_user(id: int):",
      "    return id",
      "",
      "",
      "@dataclass(frozen=True)",
      "class User(Base, metaclass=Meta):",
      "    @property",
      "    def name(self):",
      '        return "x"',
      "",
      "    async def save(self):",
      "        pass",
      "",
    ].join("\n");
    expect(json(getDefinitions(parse(source)))).toEqual([
      {
        name: "get_user",
        kind: "function",
        async: true,
        decorators: ['router.get("/users/{id}")'],
        line: 7,
        column: 11,
        parameters: [{ name: "id", annotation: "int", kind: "positional-or-keyword" }],
        nested: [],
      },
      {
        name: "User",
        kind: "class",
        decorators: ["dataclass(frozen=True)"],
        bases: ["Base", "metaclass=Meta"],
        line: 12,
        column: 7,
        attributes: [],
        nested: [],
        methods: [
          { name: "name", async: false, decorators: ["property"], line: 14, column: 9, parameters: [{ name: "self", kind: "positional-or-keyword" }], nested: [] },
          { name: "save", async: true, decorators: [], line: 17, column: 15, parameters: [{ name: "self", kind: "positional-or-keyword" }], nested: [] },
        ],
      },
    ]);
  });

  it("leaves definitions nested in a function, a class or a compound statement out of the top level", () => {
    const source = "if TYPE_CHECKING:\n    class Hidden:\n        pass\n\nclass A:\n    class Inner:\n        pass\n    x = 1\n\ndef outer():\n    def inner():\n        pass\n";
    expect(json(getDefinitions(parse(source))).map(({ name, kind }) => ({ name, kind }))).toEqual([
      { name: "A", kind: "class" },
      { name: "outer", kind: "function" },
    ]);
  });

  it("returns [] for a file with no definition", () => {
    expect(getDefinitions(parse("x = 1\n"))).toEqual([]);
  });
});

describe("queries leave the file as it is", () => {
  it("emits no write for any query", async () => {
    const source = "import os\n\nclass A(B):\n    def f(self):\n        os.remove(p)\n";
    const outcome = await apply(source, async (h) => {
      await h.calls();
      await h.getImports();
      await h.getDefinitions();
    });
    expect(outcome.error).toBeUndefined();
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(source);
  });
});

describe("calls kind, name and receiver (A-218)", () => {
  const shape = (source: string): unknown[] => json(calls(parse(source)).map(({ callee, kind, name, receiver }) => ({ callee, kind, name, receiver })));

  it("tells a function call from a method call and omits what a callee does not have", () => {
    expect(shape("f()\nself.conn.execute(q)\nget_db().commit()\nhandlers[0]()\nUser()\n(f)()\n")).toEqual([
      { callee: "f", kind: "function", name: "f" },
      { callee: "self.conn.execute", kind: "method", name: "execute", receiver: "self.conn" },
      { callee: "get_db().commit", kind: "method", name: "commit", receiver: "get_db()" },
      { callee: "get_db", kind: "function", name: "get_db" },
      { callee: "handlers[0]" },
      { callee: "User", kind: "function", name: "User" },
      { callee: "(f)" },
    ]);
  });

  it("never writes a null for an absent field", () => {
    expect(JSON.stringify(calls(parse("f()\nhandlers[0]()\n")))).not.toContain("null");
  });
});

describe("calls qualified (A-219)", () => {
  const qualified = (source: string) => calls(parse(source)).map((call) => call.qualified);

  it.each([
    ["import subprocess as sp\nsp.run(c)\n", "subprocess.run"],
    ["from os import system\nsystem(c)\n", "os.system"],
    ["from os import path as p\np.join()\n", "os.path.join"],
    ["import os.path\nos.path.join()\n", "os.path.join"],
    ["import a.b as x\nx.f()\n", "a.b.f"],
    ["import a as x\nx.f()\n", "a.f"],
    ["from a import b as c\nc.d()\n", "a.b.d"],
    ["x.f()\nimport a as x\n", "a.f"],
    ["import os\nimport os.path\nos.getcwd()\n", "os.getcwd"],
    ["import os\nimport os\nos.getcwd()\n", "os.getcwd"],
    ["from __future__ import annotations\n\ndef f(): ...\nf()\n", undefined],
  ])("%j gives %j", (source, expected) => {
    expect(qualified(source).at(-1)).toBe(expected);
  });

  it.each([
    ["import json\njson = load()\njson.dumps(x)\n"],
    ["import json\nimport simplejson as json\njson.dumps(x)\n"],
    ["import json\ndef f(json):\n    json.dumps(x)\n"],
    ["import json\nfor json in xs:\n    json.dumps(x)\n"],
    ["import json\ndef json():\n    pass\njson.dumps(x)\n"],
    ["from .m import g\ng()\n"],
    ["from . import g\ng()\n"],
    ["from m import *\ng()\n"],
    ["from os import *\nlen(x)\nstr(b)\nsystem(c)\n"],
    ["import os\nget_db().commit()\n"],
    ["eval(s)\nlen(s)\nh.update(d)\n"],
  ])("leaves it out: %j", (source) => {
    expect(qualified(source).filter((value) => value !== undefined)).toEqual([]);
  });

  it("never writes a null or an undefined key for it", () => {
    expect(Object.keys(calls(parse("eval(s)\n"))[0]!)).toEqual(["callee", "line", "column", "args", "kind", "name"]);
  });
});

describe("calls argument kind (A-220)", () => {
  it("gives each positional, keyword and unpacked argument its kind and keeps the fields it had", () => {
    const source = 'run("ls", cmd, 3, None, f"{u}", "a" + n, make(), *rest, mode="x", flag=True, **opts)\n';
    expect(json(calls(parse(source), "run")[0]!.args)).toEqual([
      { text: '"ls"', constant: true, value: "ls", kind: "string" },
      { text: "cmd", constant: false, kind: "identifier" },
      { text: "3", constant: true, value: 3, kind: "number" },
      { text: "None", constant: true, kind: "null" },
      { text: 'f"{u}"', constant: false, kind: "interpolated" },
      { text: '"a" + n', constant: false, kind: "concatenation" },
      { text: "make()", constant: false, kind: "call" },
      { text: "*rest", constant: false, kind: "other" },
      { name: "mode", text: '"x"', constant: true, value: "x", kind: "string" },
      { name: "flag", text: "True", constant: true, kind: "boolean" },
      { text: "**opts", constant: false, kind: "other" },
    ]);
  });

  it.each([
    ['"x" "y"', "string"],
    ['"a" + "b"', "string"],
    ['"n=%s" % n', "interpolated"],
    ["-3", "number"],
    ["(n)", "identifier"],
    ["ALG", "identifier"],
    ['b"x"', "other"],
    ["user.name", "other"],
    ["[1]", "other"],
    ["k=3", "number"],
    ["k=make()", "call"],
    ["x for x in xs", "other"],
  ])("classifies the argument %s as %s from its syntax alone", (argument, kind) => {
    expect(calls(parse(`ALG = "md5"\nf(${argument})\n`), "f")[0]!.args[0]!.kind).toBe(kind as AssignmentValueKind);
  });

  it("classifies an argument the way getAssignments classifies a value", () => {
    for (const value of ['"x"', "3", "None", "f(x)", "a.b", "[1]", '"a" + n', "n"]) {
      const [assigned] = getAssignments(parse(`v = ${value}\n`));
      expect(calls(parse(`f(${value})\n`), "f")[0]!.args[0]!.kind).toBe(assigned!.value.kind);
    }
  });
});

describe("getDefinitions parameters (A-224)", () => {
  it("lists each parameter with its annotation, default and kind, and not the / or the bare *", () => {
    const source = 'def f(a, b: int, /, c, d: str = "x", *args: int, e, h=1, **kw):\n    pass\n\n\ndef g(a, *, k=None):\n    pass\n\n\ndef h():\n    pass\n';
    expect(json(getDefinitions(parse(source))).map((definition) => (definition as { parameters: unknown }).parameters)).toEqual([
      [
        { name: "a", kind: "positional-only" },
        { name: "b", annotation: "int", kind: "positional-only" },
        { name: "c", kind: "positional-or-keyword" },
        { name: "d", annotation: "str", default: '"x"', kind: "positional-or-keyword" },
        { name: "args", annotation: "int", kind: "var-positional" },
        { name: "e", kind: "keyword-only" },
        { name: "h", default: "1", kind: "keyword-only" },
        { name: "kw", kind: "var-keyword" },
      ],
      [
        { name: "a", kind: "positional-or-keyword" },
        { name: "k", default: "None", kind: "keyword-only" },
      ],
      [],
    ]);
  });

  it("lists the receiver of a method like any parameter, an untyped *args and a keyword-only one after *args", () => {
    const [entry] = json(getDefinitions(parse("class A:\n    def f(self, *args, k=1): ...\n"))) as { methods: { parameters: unknown }[] }[];
    expect(entry!.methods[0]!.parameters).toEqual([
      { name: "self", kind: "positional-or-keyword" },
      { name: "args", kind: "var-positional" },
      { name: "k", default: "1", kind: "keyword-only" },
    ]);
  });

  it("never writes a null for an absent annotation or default", () => {
    expect(JSON.stringify(getDefinitions(parse("def f(a, b=1, c: int): ...\n")))).not.toContain("null");
  });
});

describe("getDefinitions attributes (A-225)", () => {
  it("lists the plain names that a statement of the class body assigns", () => {
    const source = "class Config(Base):\n    debug = False\n    name: str\n    port: int = 8080\n    a = b = None\n    x, y = 1, 2\n    z += 1\n    k = 'v'\n\n    def run(self):\n        self.z = 1\n";
    const [entry] = json(getDefinitions(parse(source))) as { attributes: unknown[] }[];
    expect(entry!.attributes).toEqual([
      { name: "debug", line: 2, column: 5, value: { kind: "boolean", text: "False" } },
      { name: "name", annotation: "str", line: 3, column: 5 },
      { name: "port", annotation: "int", line: 4, column: 5, value: { kind: "number", text: "8080" } },
      { name: "a", line: 5, column: 5, value: { kind: "null", text: "None" } },
      { name: "b", line: 5, column: 9, value: { kind: "null", text: "None" } },
      { name: "k", line: 8, column: 5, value: { kind: "string", text: "'v'", string: "v" } },
    ]);
  });

  it("leaves out what a method, a nested class, an if or a try assigns, and an attribute or a subscript target", () => {
    const source = "class A:\n    class B:\n        inner = 1\n    if x:\n        cond = 1\n    try:\n        t = 1\n    except E:\n        pass\n    obj.attr = 1\n    items[0] = 1\n";
    const [entry] = json(getDefinitions(parse(source))) as { attributes: unknown[] }[];
    expect(entry!.attributes).toEqual([]);
  });
});

describe("getDefinitions nested (A-226)", () => {
  const source = [
    "def outer(x):",
    "    def inner(y):",
    "        pass",
    "    class Local:",
    "        pass",
    "    if x:",
    "        def skipped():",
    "            pass",
    "",
    "",
    "class A:",
    "    class B:",
    "        def m(self):",
    "            def helper():",
    "                pass",
    "    def n(self):",
    "        pass",
    "",
  ].join("\n");

  it("lists the definitions of a body on their parent, to any depth, and none at the top level", () => {
    expect(json(getDefinitions(parse(source)))).toEqual([
      {
        name: "outer",
        kind: "function",
        async: false,
        decorators: [],
        line: 1,
        column: 5,
        parameters: [{ name: "x", kind: "positional-or-keyword" }],
        nested: [
          { name: "inner", kind: "function", async: false, decorators: [], line: 2, column: 9, parameters: [{ name: "y", kind: "positional-or-keyword" }], nested: [] },
          { name: "Local", kind: "class", decorators: [], bases: [], line: 4, column: 11, attributes: [], nested: [], methods: [] },
        ],
      },
      {
        name: "A",
        kind: "class",
        decorators: [],
        bases: [],
        line: 11,
        column: 7,
        attributes: [],
        nested: [
          {
            name: "B",
            kind: "class",
            decorators: [],
            bases: [],
            line: 12,
            column: 11,
            attributes: [],
            nested: [],
            methods: [
              {
                name: "m",
                async: false,
                decorators: [],
                line: 13,
                column: 13,
                parameters: [{ name: "self", kind: "positional-or-keyword" }],
                nested: [{ name: "helper", kind: "function", async: false, decorators: [], line: 14, column: 17, parameters: [], nested: [] }],
              },
            ],
          },
        ],
        methods: [{ name: "n", async: false, decorators: [], line: 16, column: 9, parameters: [{ name: "self", kind: "positional-or-keyword" }], nested: [] }],
      },
    ]);
  });

  it("keeps a decorated nested definition with its decorators and the methods of a class out of its nested", () => {
    const [entry] = json(getDefinitions(parse("class A:\n    @property\n    def p(self): ...\n    @dataclass\n    class B: ...\n"))) as { methods: { name: string }[]; nested: { name: string; decorators: string[] }[] }[];
    expect(entry!.methods.map((method) => method.name)).toEqual(["p"]);
    expect(entry!.nested.map(({ name, decorators }) => ({ name, decorators }))).toEqual([{ name: "B", decorators: ["dataclass"] }]);
  });
});

describe("getImports absoluteModule (A-227)", () => {
  const read = (source: string, path: string | undefined): { module: string; level: number; absoluteModule?: string }[] =>
    json(getImports(parse(source, path === undefined ? undefined : { path }))).map(({ module, level, absoluteModule }) => ({ module, level, ...(absoluteModule !== undefined && { absoluteModule }) }));

  it("resolves each relative import against the path of the file, taking the workspace root for the package root", () => {
    const source = "from .models import User\nfrom . import utils\nfrom ..core import db\nfrom ...x import y\nfrom .. import z\nfrom .... import w\nimport os\nfrom app.db import *\n";
    expect(read(source, "app/api/users.py")).toEqual([
      { module: "models", level: 1, absoluteModule: "app.api.models" },
      { module: "", level: 1, absoluteModule: "app.api" },
      { module: "core", level: 2, absoluteModule: "app.core" },
      { module: "x", level: 3, absoluteModule: "x" },
      { module: "", level: 2, absoluteModule: "app" },
      { module: "", level: 4 },
      { module: "os", level: 0 },
      { module: "app.db", level: 0 },
    ]);
  });

  it("treats __init__.py like any other file of its directory", () => {
    expect(read("from .m import a\n", "app/api/__init__.py")).toEqual([{ module: "m", level: 1, absoluteModule: "app.api.m" }]);
  });

  it.each([
    ["m.py", "from .a import b", "a"],
    ["m.py", "from . import b", undefined],
    ["m.py", "from ..a import b", undefined],
    ["my-app/m.py", "from .a import b", undefined],
    ["class/m.py", "from .a import b", undefined],
    ["./app/m.py", "from .a import b", "app.a"],
  ])("%s with `%s` gives %j", (path, statement, expected) => {
    expect(read(`${statement}\n`, path)[0]!.absoluteModule).toBe(expected);
  });

  it("gives none when the document was opened without a path, and never writes a null", () => {
    expect(read("from .a import b\n", undefined)[0]!.absoluteModule).toBeUndefined();
    expect(JSON.stringify(getImports(parse("from . import b\n", { path: "m.py" })))).not.toContain("null");
  });

  it("is reached through find() with the path the handle was opened on", async () => {
    const { client } = makeSpyClient({ "pkg/mod.py": "from .m import a\n" });
    let found: { absoluteModule?: string }[] = [];
    await defineFactory<void>(async () => {
      found = await python.find("pkg/mod.py").getImports();
    })(undefined, { client });
    expect(found.map((entry) => entry.absoluteModule)).toEqual(["pkg.m"]);
  });
});
