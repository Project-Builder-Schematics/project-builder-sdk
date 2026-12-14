import { describe, it, expect, spyOn } from "bun:test";
import * as python from "../../../../../../../src/dialects/python/index.ts";
import { apply } from "./harness.ts";

const SOURCE = "import os\nfrom app.db import session\n\nclass Orders:\n    pass\n";

describe("withTree and isValidPython on the public entry", () => {
  it("withTree answers a query inside inspect and leaves the file unchanged", async () => {
    let modules: string[] = [];
    const outcome = await apply(SOURCE, async (h) => {
      modules = await h.inspect((doc) => python.withTree(doc.text, (root) => root.descendantsOfType("dotted_name").map((node) => node!.text)));
    });
    expect(outcome.error).toBeUndefined();
    expect(modules).toEqual(["os", "app.db", "session"]);
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(SOURCE);
  });

  it("withTree frees the tree after fn returns and after fn throws", () => {
    const freed = spyOn(python.astLibrary.Tree.prototype, "delete");
    try {
      expect(python.withTree(SOURCE, (root) => root.type)).toBe("module");
      expect(freed).toHaveBeenCalledTimes(1);
      expect(() =>
        python.withTree(SOURCE, () => {
          throw new Error("query failed");
        })
      ).toThrow("query failed");
      expect(freed).toHaveBeenCalledTimes(2);
    } finally {
      freed.mockRestore();
    }
  });

  it("isValidPython is true for valid Python, an undefined name included, and false for a syntax error", () => {
    expect(python.isValidPython(SOURCE)).toBe(true);
    expect(python.isValidPython("print(undefined_name)\n")).toBe(true);
    expect(python.isValidPython("def f(:\n    pass\n")).toBe(false);
    expect(python.isValidPython("class A:\npass\n")).toBe(false);
  });

  it.each([
    ["an empty block", "class A:\npass\n"],
    ["an unexpected indent", "x = 1\n    y = 2\n"],
    ["a dedent to a level no block has", "def f():\n    x = 1\n  y = 2\n"],
    ["a clause out of line with its statement", "if x:\n    pass\n  else:\n    pass\n"],
    ["a body only a comment holds", "def f():\n    # todo\n"],
    ["a tab against eight spaces among siblings", "if x:\n\ta = 1\n        b = 2\n"],
  ])("isValidPython refuses %s, as CPython does", (_, source) => {
    expect(python.isValidPython(source)).toBe(false);
  });

  it.each([
    ["a type parameter default (3.13)", "def f[T = int](): pass\n"],
    ["a lazy import (3.15)", "lazy import os\n"],
  ])("isValidPython refuses %s, which the Python 3.12 grammar does not know", (_, source) => {
    expect(python.isValidPython(source)).toBe(false);
  });

  it.each([
    ["tabs", "class A:\n\tdef f(self):\n\t\treturn 1\n"],
    ["one block indented with a tab and the next with eight spaces", "if x:\n\tpass\nelse:\n        pass\n"],
    ["continuation lines inside brackets and strings", "x = (1,\n  2)\ny = '''a\n  b'''\n"],
    ["simple statements on the header line", "if a: b = 1; c = 2\n"],
    ["a comment at any indentation", "def f():\n        # far\n    return 1\n# end\n"],
  ])("isValidPython accepts %s", (_, source) => {
    expect(python.isValidPython(source)).toBe(true);
  });

  it(".modify edits the live document and keeps a BOM and CRLF", async () => {
    const source = "\uFEFFDEBUG = True\r\n";
    const outcome = await apply(source, (h) => h.modify((doc) => void (doc.text = doc.text.replace("True", "False"))));
    expect(outcome.error).toBeUndefined();
    expect(outcome.content).toBe("\uFEFFDEBUG = False\r\n");
  });
});
