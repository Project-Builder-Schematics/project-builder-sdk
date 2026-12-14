import { describe, it } from "bun:test";
import type { ParameterOptions } from "../../../../../../../src/dialects/python/index.ts";
import { expectFile, expectReject, type PythonHandle } from "./harness.ts";

const add = (target: string, name: string, options?: ParameterOptions) => (h: PythonHandle) => h.addParameter(target, name, options);

describe("addParameter target (A-221)", () => {
  it.each([
    ["def f():\n    pass\n", "f", "def f(x):\n    pass\n"],
    ["@cache\nasync def f(a):\n    pass\n", "f", "@cache\nasync def f(a, x):\n    pass\n"],
    ["class A:\n    def f(self):\n        pass\n", "A.f", "class A:\n    def f(self, x):\n        pass\n"],
    ["class A:\n    @property\n    async def f(self):\n        pass\n", "A.f", "class A:\n    @property\n    async def f(self, x):\n        pass\n"],
  ])("finds the function of %j named %s", (before, target, after) => expectFile(before, add(target, "x"), after));

  it.each([
    ["x = 1\n", "f"],
    ["def f():\n    pass\n\ndef f():\n    pass\n", "f"],
    ["class A:\n    def f(self):\n        pass\n", "f"],
    ["def f():\n    def g():\n        pass\n", "g"],
    ["if x:\n    def f():\n        pass\n", "f"],
    ["class A:\n    pass\n", "A.f"],
    ["class A:\n    def f(self):\n        pass\n\n    def f(self, a):\n        pass\n", "A.f"],
    ["class A:\n    def f(self):\n        pass\n\nclass A:\n    pass\n", "A.f"],
    ["class A:\n    class B:\n        def f(self):\n            pass\n", "B.f"],
  ])("rejects the target of %j: %s", (content, target) => expectReject(content, add(target, "x"), "addParameter"));

  it.each([
    ["A.B.f", "x", "target"],
    ["f.", "x", "target"],
    ["def", "x", "target"],
    ["f", "class", "name"],
    ["f", "1x", "name"],
    ["f", "*args", "name"],
  ])("rejects the target %j with the name %j by the argument `%s`", (target, name, argument) =>
    expectReject("def f():\n    pass\n", add(target, name), `\`${argument}\` ${JSON.stringify(argument === "target" ? target : name)} is `)
  );
});

describe("addParameter writing (A-222)", () => {
  it.each([
    ["def f(a):\n    pass\n", {}, "def f(a, x):\n    pass\n"],
    ["def f(a):\n    pass\n", { type: "int" }, "def f(a, x: int):\n    pass\n"],
    ["def f(a):\n    pass\n", { default: "None" }, "def f(a, x=None):\n    pass\n"],
    ["def f(a):\n    pass\n", { type: "str | None", default: "None" }, "def f(a, x: str | None = None):\n    pass\n"],
    ["def f(a) -> int:\n    return 1\n", {}, "def f(a, x) -> int:\n    return 1\n"],
    ["def f(\n    a,\n    b,\n):\n    pass\n", {}, "def f(\n    a,\n    b,\n    x,\n):\n    pass\n"],
    ["def f(\n    a,\n    b\n):\n    pass\n", {}, "def f(\n    a,\n    b,\n    x\n):\n    pass\n"],
    ["def f(\n    a,  # first\n    b,  # second\n):\n    pass\n", {}, "def f(\n    a,  # first\n    b,  # second\n    x,\n):\n    pass\n"],
    ["def f(\n    a,\n    b,\n):\n    pass\n", { position: "before:b" }, "def f(\n    a,\n    x,\n    b,\n):\n    pass\n"],
    ["def f(a,):\n    pass\n", {}, "def f(a, x,):\n    pass\n"],
    ["def f(a):\r\n    pass\r\n", {}, "def f(a, x):\r\n    pass\r\n"],
    ["def f(\r\n    a,\r\n):\r\n    pass\r\n", {}, "def f(\r\n    a,\r\n    x,\r\n):\r\n    pass\r\n"],
    ["def f(x: int = 1):\n    pass\n", { type: "int", default: "1" }, "def f(x: int = 1):\n    pass\n"],
    ["def f(x:int=1):\n    pass\n", { type: "int", default: "1" }, "def f(x:int=1):\n    pass\n"],
    ["def f(a, x):\n    pass\n", { position: "before:a" }, "def f(a, x):\n    pass\n"],
  ] as [string, ParameterOptions, string][])("%j with %j", (before, options, after) => expectFile(before, add("f", "x", options), after));

  it.each([
    ["def f(x):\n    pass\n", { type: "int" }],
    ["def f(x: int):\n    pass\n", {}],
    ["def f(x: int):\n    pass\n", { type: "str" }],
    ["def f(x=1):\n    pass\n", {}],
    ["def f(x=1):\n    pass\n", { default: "2" }],
    ["def f(*x):\n    pass\n", {}],
    ["def f(**x):\n    pass\n", {}],
  ] as [string, ParameterOptions][])("rejects a parameter of the same name that differs: %j with %j", (before, options) => expectReject(before, add("f", "x", options), "addParameter"));

  it.each([{ type: "int, str" }, { type: "int =" }, { default: "1 +" }, { default: "a, b" }, { default: "" }, { type: "a=b" }, { type: 3 }] as ParameterOptions[])(
    "rejects an annotation or a default that is not one expression: %j",
    (options) => expectReject("def f(a):\n    pass\n", add("f", "x", options), "`options` must ")
  );

  it("rejects an option it does not define", () => expectReject("def f(a):\n    pass\n", add("f", "x", { after: "a" } as ParameterOptions), "`options` must hold only"));
});

describe("addParameter position and ordering (A-223)", () => {
  it.each([
    ["def f(a, b=1):\n    pass\n", "f", { default: "2" }, "def f(a, b=1, x=2):\n    pass\n"],
    ["def f(a, b):\n    pass\n", "f", { position: "before:b" }, "def f(a, x, b):\n    pass\n"],
    ["def f(a, b=1):\n    pass\n", "f", { position: "before:b" }, "def f(a, x, b=1):\n    pass\n"],
    ["def f(a=1, b=2):\n    pass\n", "f", { default: "3", position: "before:a" }, "def f(x=3, a=1, b=2):\n    pass\n"],
    ["def f(a, *args, k):\n    pass\n", "f", {}, "def f(a, x, *args, k):\n    pass\n"],
    ["def f(a, *, k):\n    pass\n", "f", {}, "def f(a, x, *, k):\n    pass\n"],
    ["def f(a, b=1, *, k):\n    pass\n", "f", { position: "before:k" }, "def f(a, b=1, *, x, k):\n    pass\n"],
    ["def f(a, /, b):\n    pass\n", "f", {}, "def f(a, /, b, x):\n    pass\n"],
    ["def f(a, /):\n    pass\n", "f", {}, "def f(a, /, x):\n    pass\n"],
    ["def f(*args, **kw):\n    pass\n", "f", {}, "def f(x, *args, **kw):\n    pass\n"],
    ["def f(*args, **kw):\n    pass\n", "f", { position: "before:kw" }, "def f(*args, x, **kw):\n    pass\n"],
    ["def f(**kw):\n    pass\n", "f", {}, "def f(x, **kw):\n    pass\n"],
    ["def f():\n    pass\n", "f", {}, "def f(x):\n    pass\n"],
    ["def f(self):\n    pass\n", "f", { position: "before:self" }, "def f(x, self):\n    pass\n"],
    ["class A:\n    def f(self):\n        pass\n", "A.f", {}, "class A:\n    def f(self, x):\n        pass\n"],
    ["class A:\n    @classmethod\n    def f(cls):\n        pass\n", "A.f", {}, "class A:\n    @classmethod\n    def f(cls, x):\n        pass\n"],
    ["class A:\n    @staticmethod\n    def f():\n        pass\n", "A.f", {}, "class A:\n    @staticmethod\n    def f(x):\n        pass\n"],
    ["class A:\n    @staticmethod\n    def f(a):\n        pass\n", "A.f", { position: "before:a" }, "class A:\n    @staticmethod\n    def f(x, a):\n        pass\n"],
  ] as [string, string, ParameterOptions, string][])("%j at %s with %j", (before, target, options, after) => expectFile(before, add(target, "x", options), after));

  it.each([
    ["def f(a, b=1):\n    pass\n", "f", {}],
    ["def f(a, b=1, *, k):\n    pass\n", "f", {}],
    ["def f(a, b):\n    pass\n", "f", { default: "1", position: "before:b" }],
    ["def f(a, /, b=1):\n    pass\n", "f", {}],
    ["def f(a):\n    pass\n", "f", { position: "before:y" }],
    ["class A:\n    def f(self, a):\n        pass\n", "A.f", { position: "before:self" }],
    ["class A:\n    @classmethod\n    def f(cls, a):\n        pass\n", "A.f", { position: "before:cls" }],
    ["class A:\n    def f():\n        pass\n", "A.f", {}],
    ["class A:\n    def f(*args):\n        pass\n", "A.f", {}],
    ["class A:\n    def f(*, k):\n        pass\n", "A.f", {}],
  ] as [string, string, ParameterOptions][])("rejects the insertion into %j at %s with %j", (before, target, options) => expectReject(before, add(target, "x", options), "addParameter"));

  it.each(["start", 0, "before:", "before:a b", "before:class", "after:a"])("rejects the position %j", (position) =>
    expectReject("def f(a):\n    pass\n", add("f", "x", { position } as unknown as ParameterOptions), "`options` must ")
  );
});
