import { describe, it } from "bun:test";
import { expectFile, expectReject, type PythonHandle } from "./harness.ts";

describe("argument checks (A-176)", () => {
  it.each([
    ["module", (h: PythonHandle) => h.addImport("os; import sys")],
    ["module", (h: PythonHandle) => h.addImport("class")],
    ["module", (h: PythonHandle) => h.addImport(".models")],
    ["name", (h: PythonHandle) => h.addImport("os", { name: "path.join" })],
    ["alias", (h: PythonHandle) => h.addImport("numpy", { alias: "not" })],
    ["options", (h: PythonHandle) => h.addImport("os", { as: "x" } as never)],
    ["base", (h: PythonHandle) => h.addBaseClass("A", "Base, Other")],
    ["base", (h: PythonHandle) => h.addBaseClass("A", "f()")],
    ["base", (h: PythonHandle) => h.addBaseClass("A", "Base # c")],
    ["className", (h: PythonHandle) => h.addBaseClass("def", "Base")],
    ["source", (h: PythonHandle) => h.addMember("A", "x = 1\ny = 2")],
    ["source", (h: PythonHandle) => h.addMember("A", "print(1)")],
    ["source", (h: PythonHandle) => h.addMember("A", "def f(:")],
  ] as const)("rejects a bad `%s` before reading the file", async (argument, chain) => {
    await expectReject("class A:\n    pass\n", chain as never, `\`${argument}\``);
  });

  it("allows soft keywords as names", async () => {
    await expectFile("x = 1\n", (h: PythonHandle) => h.addImport("app", { name: "match" }), "from app import match\n\nx = 1\n");
  });
});

describe("addImport (A-179)", () => {
  it.each([
    ["x = 1\n", "os", {}, "import os\n\nx = 1\n"],
    ["import os\n\nx = 1\n", "sys", {}, "import os\nimport sys\n\nx = 1\n"],
    ["import os\n\nx = 1\n", "os", {}, "import os\n\nx = 1\n"],
    ["import os\n\nx = 1\n", "numpy", { alias: "np" }, "import os\nimport numpy as np\n\nx = 1\n"],
    ["import os\n\nx = 1\n", ".models", { name: "User" }, "import os\nfrom .models import User\n\nx = 1\n"],
    ["from app.models import User\n\nx = 1\n", "app.models", { name: "Order" }, "from app.models import User, Order\n\nx = 1\n"],
    ["from app.models import (\n    User,\n)\n", "app.models", { name: "Order" }, "from app.models import (\n    User,\n    Order,\n)\n"],
    ["from app.models import (\n    User\n)\n", "app.models", { name: "Order" }, "from app.models import (\n    User,\n    Order\n)\n"],
    ['"""Doc."""\n\nx = 1\n', "os", {}, '"""Doc."""\n\nimport os\n\nx = 1\n'],
    ["import os\n\nx = 1\n", "__future__", { name: "annotations" }, "from __future__ import annotations\nimport os\n\nx = 1\n"],
    ['"""Doc."""\nfrom __future__ import division\nimport os\n', "__future__", { name: "annotations" }, '"""Doc."""\nfrom __future__ import division\nfrom __future__ import annotations\nimport os\n'],
    ["from app import User  # noqa\n", "app", { name: "Order" }, "from app import User, Order  # noqa\n"],
    ["import os  # system\nx = 1\n", "sys", {}, "import os  # system\nimport sys\nx = 1\n"],
    ["from app.db import *\n", "app.db", { name: "Session" }, "from app.db import *\nfrom app.db import Session\n"],
    ["import os\n", "os.path", {}, "import os\nimport os.path\n"],
    ["import os.path\n", "os", {}, "import os.path\n"],
    ["from app import User as U\n", "app", { name: "User", alias: "U" }, "from app import User as U\n"],
    ["", "os", {}, "import os\n"],
    ["# only a comment\n", "os", {}, "# only a comment\nimport os\n"],
    ["import os\r\n\r\nx = 1\r\n", "sys", {}, "import os\r\nimport sys\r\n\r\nx = 1\r\n"],
  ] as const)("%#: adds the import in its place or leaves the file as it is", async (before, module, options, after) => {
    await expectFile(before, (h: PythonHandle) => h.addImport(module, options), after);
  });

  it.each([
    ["from app.legacy import User\n"],
    ["class User:\n    pass\n"],
    ["User = None\n"],
    ["def User():\n    pass\n"],
    ["import User\n"],
  ])("rejects a name the module binds to something else: %j", async (content) => {
    await expectReject(content, (h: PythonHandle) => h.addImport("app.users", { name: "User" }), "addImport");
  });

  it("an import inside a function does not bind the name at the top level", async () => {
    await expectFile("def f():\n    from legacy import User\n", (h: PythonHandle) => h.addImport("app", { name: "User" }), "from app import User\n\ndef f():\n    from legacy import User\n");
  });
});

describe("addBaseClass (A-180)", () => {
  it.each([
    ["class A:\n    pass\n", "class A(Base):\n    pass\n"],
    ["class A():\n    pass\n", "class A(Base):\n    pass\n"],
    ["class A(B):\n    pass\n", "class A(B, Base):\n    pass\n"],
    ["class A(B, metaclass=M):\n    pass\n", "class A(B, Base, metaclass=M):\n    pass\n"],
    ["class A(metaclass=M):\n    pass\n", "class A(Base, metaclass=M):\n    pass\n"],
    ["class A(Base):\n    pass\n", "class A(Base):\n    pass\n"],
    ["class A( Base ):\n    pass\n", "class A( Base ):\n    pass\n"],
    ["class A(\n    B,\n):\n    pass\n", "class A(\n    B,\n    Base,\n):\n    pass\n"],
    ["class A(\n    B\n):\n    pass\n", "class A(\n    B,\n    Base\n):\n    pass\n"],
    ["class A[T]:\n    pass\n", "class A[T](Base):\n    pass\n"],
    ["@dataclass\nclass A:\n    pass\n", "@dataclass\nclass A(Base):\n    pass\n"],
  ])("%#: appends the base or leaves the file as it is", async (before, after) => {
    await expectFile(before, (h: PythonHandle) => h.addBaseClass("A", "Base"), after);
  });

  it.each([
    ["class A:\n    pass\n", "models.Model", "django.db", "from django.db import models\n\nclass A(models.Model):\n    pass\n"],
    ["from django.db import models\n\nclass A:\n    pass\n", "models.Model", "django.db", "from django.db import models\n\nclass A(models.Model):\n    pass\n"],
    ["import os\n\nclass A:\n    pass\n", "Generic[T]", "typing", "import os\nfrom typing import Generic\n\nclass A(Generic[T]):\n    pass\n"],
    ["from .base import Entity\n\nclass A:\n    pass\n", "Entity", ".base", "from .base import Entity\n\nclass A(Entity):\n    pass\n"],
  ])("%#: imports the base when the module does not", async (before, base, from, after) => {
    await expectFile(before, (h: PythonHandle) => h.addBaseClass("A", base, { from }), after);
  });

  it("rejects an import whose name the module binds to something else, and changes nothing", async () => {
    await expectReject("from legacy import models\n\nclass A:\n    pass\n", (h: PythonHandle) => h.addBaseClass("A", "models.Model", { from: "django.db" }), "addBaseClass");
  });
});

describe("class targets (A-178)", () => {
  it.each([["class B:\n    pass\n"], ["class A:\n    pass\n\nclass A:\n    pass\n"], ["class B:\n    class A:\n        pass\n"], ["def A():\n    pass\n"], ["if x:\n    class A:\n        pass\n"]])(
    "rejects a file without exactly one top-level class A: %j",
    async (content) => {
      await expectReject(content, (h: PythonHandle) => h.addMember("A", "x = 1"), "addMember");
    }
  );
});

describe("addMember (A-177, A-181)", () => {
  it.each([
    ["class A:\n    x = 1\n", "y = 2", "class A:\n    x = 1\n    y = 2\n"],
    ["class A:\n    x = 1\n\n    def f(self):\n        return 1\n", "def g(self):\n    return 2", "class A:\n    x = 1\n\n    def f(self):\n        return 1\n\n    def g(self):\n        return 2\n"],
    ["class A:\n    def f(self):\n        return 1\n", "def f(self):\n    return 1", "class A:\n    def f(self):\n        return 1\n"],
    ['@dataclass\nclass A:\n    """Doc."""\n', "x: int = 0", '@dataclass\nclass A:\n    """Doc."""\n    x: int = 0\n'],
    ["class A:\n  x = 1\n\n  def f(self):\n    return 1\n", "def g(self):\n    return 2", "class A:\n  x = 1\n\n  def f(self):\n    return 1\n\n  def g(self):\n      return 2\n"],
    ["class A: pass\n", "x = 1", "class A:\n    pass\n    x = 1\n"],
    ["def f():\n\treturn 1\n\nclass A: pass\n", "x = 1", "def f():\n\treturn 1\n\nclass A:\n\tpass\n\tx = 1\n"],
    ["class A:\n    pass\n", "def f(self):\n    return 1", "class A:\n    pass\n\n    def f(self):\n        return 1\n"],
    ["class A:\n    pass\n", "@property\ndef name(self):\n    return 1", "class A:\n    pass\n\n    @property\n    def name(self):\n        return 1\n"],
    ["class A:\n    x = 1  # one\n", "y = 2", "class A:\n    x = 1  # one\n    y = 2\n"],
    ["class A:\r\n    x = 1\r\n", "y = 2", "class A:\r\n    x = 1\r\n    y = 2\r\n"],
    ["class A:\n    x = 1\n\nclass B:\n    pass\n", "y = 2", "class A:\n    x = 1\n    y = 2\n\nclass B:\n    pass\n"],
  ])("%#: appends the member or leaves the file as it is", async (before, source, after) => {
    await expectFile(before, (h: PythonHandle) => h.addMember("A", source), after);
  });

  it("keeps the lines of a multi-line string in the member as written", async () => {
    const source = 'def f(self):\n    return """a\nb\n  c"""';
    await expectFile("class A:\n    pass\n", (h: PythonHandle) => h.addMember("A", source), 'class A:\n    pass\n\n    def f(self):\n        return """a\nb\n  c"""\n');
  });

  it("writes a source indented as a whole at the body's indentation", async () => {
    await expectFile("class A:\n    pass\n", (h: PythonHandle) => h.addMember("A", "        def f(self):\n            return 1"), "class A:\n    pass\n\n    def f(self):\n        return 1\n");
  });
});

describe("addFunction (A-217)", () => {
  it.each([
    ["def a():\n    pass", "def b():\n    return 1", "def a():\n    pass\n\ndef b():\n    return 1"],
    ["def a():\n    pass\n", "def b():\n    return 1\n", "def a():\n    pass\n\ndef b():\n    return 1\n"],
    ["def b():\n    return 1", "def b():\n  return 1", "def b():\n    return 1"],
    ["x = 1", "@cache\nasync def c():\n    return 1", "x = 1\n\n@cache\nasync def c():\n    return 1"],
    ["class A:\n    def b(self):\n        pass", "def b():\n    return 1", "class A:\n    def b(self):\n        pass\n\ndef b():\n    return 1"],
    ["def f():\n    def b():\n        pass\n", "def b():\n    return 1", "def f():\n    def b():\n        pass\n\ndef b():\n    return 1\n"],
    ["def a():\n    pass\r\n", "def b():\n    return 1", "def a():\n    pass\r\n\r\ndef b():\r\n    return 1\r\n"],
    ["def a():\n    pass\n\n\n", "def b():\n    pass", "def a():\n    pass\n\ndef b():\n    pass\n\n\n"],
    ["", "def b():\n    pass", "def b():\n    pass\n"],
    ["@d\ndef b():\n    return 1\n", "@d\ndef b():\n  return 1", "@d\ndef b():\n    return 1\n"],
  ])("%#: appends the function or leaves the file as it is", async (before, source, after) => {
    await expectFile(before, (h: PythonHandle) => h.addFunction(source), after);
  });

  it.each([["def c():\n    pass\ndef d():\n    pass"], ["class C:\n    pass"], ["x = 1"], ["def c(:"], ["    def c():\n        pass"], [""], ["# only a comment"]])(
    "rejects %j as `source`",
    async (source) => {
      await expectReject("def b():\n    pass\n", (h: PythonHandle) => h.addFunction(source), "`source`");
    }
  );

  it("rejects a source that is not a string", async () => {
    await expectReject("def b():\n    pass\n", (h: PythonHandle) => h.addFunction(1 as never), "`source`");
  });

  it("rejects a function whose name the module defines with another text", async () => {
    await expectReject("def b():\n    pass\n", (h: PythonHandle) => h.addFunction("def b():\n    run()"), "addFunction");
  });

  it("rejects the same function with another decorator", async () => {
    await expectReject("def b():\n    return 1\n", (h: PythonHandle) => h.addFunction("@d\ndef b():\n    return 1"), "addFunction");
  });

  it("chains with the other ops into one edit", async () => {
    await expectFile("x = 1\n", (h: PythonHandle) => h.addImport("os").addFunction("def f():\n    return os.getcwd()"), "import os\n\nx = 1\n\ndef f():\n    return os.getcwd()\n");
  });
});

describe("ops chain into one edit", () => {
  it("adds an import, a base and a member in one write", async () => {
    await expectFile(
      "class Orders:\n    pass\n",
      (h: PythonHandle) => h.addImport("app.ports", { name: "OrderStore" }).addBaseClass("Orders", "OrderStore").addMember("Orders", "def total(self):\n    return 0"),
      "from app.ports import OrderStore\n\nclass Orders(OrderStore):\n    pass\n\n    def total(self):\n        return 0\n"
    );
  });
});
