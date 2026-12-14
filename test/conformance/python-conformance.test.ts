/**
 * The Python dialect passes the conformance kit. The fixture re-assembles the real building
 * blocks its index.ts composes (the parse/print pair and the op pack), never a mock, plus a Python
 * sample corpus.
 */
import { describe, it, expect, setDefaultTimeout } from "bun:test";
import * as expectedAstLibrary from "web-tree-sitter";
import * as python from "../../src/dialects/python/index.ts";
import { defineDialect, withOps } from "../../src/bounded-contexts/authoring/domain/services/define-dialect.ts";
import { parse, print, type PythonDocument } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/ast.ts";
import { testDialect, testOpPack, type DialectFixture } from "../../src/conformance/index.ts";
import { pythonOps } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/python/pack.ts";

setDefaultTimeout(30000);

const baseDialect = defineDialect({ extensions: [".py"], ast: { parse, print }, ops: {} });

const LARGE_UNIT = "    field_0: int = 0  # generated\n";
const LARGE_SAMPLE = `class Big:\n${LARGE_UNIT.repeat(Math.ceil((4 * 1024 * 1024) / LARGE_UNIT.length))}`;

const CORPUS = [
  '"""Orders."""\nfrom __future__ import annotations\n\nimport os\nfrom .models import Order as O\n\n\nclass Orders(Base, metaclass=Meta):\n    def total(self) -> int:\n        return sum(o.amount for o in self.items)\n',
  "\uFEFFclass A:\r\n\tdef f(self):\r\n\t\treturn 1\r\n",
  '@app.get("/users/{id}")\nasync def get_user(id: int):\n    return f"{id!r:>10}" + r"\\d" + b"\\x00".decode()\n',
  "match command.split():\n    case [action, *rest]:\n        pass\n    case _:\n        pass\n",
  "type Point = tuple[float, float]\n\ndef first[T](items: list[T]) -> T:\n    return items[0]\n",
  "# only a comment\n",
  "x = 1",
  "",
  LARGE_SAMPLE,
];

const libraryExercise: DialectFixture<typeof expectedAstLibrary>["libraryExercise"] = {
  path: "library.py",
  seed: "DEBUG = True\n",
  expect: "DEBUG = False\n",
  modify(ast, library) {
    const doc = ast as PythonDocument;
    const parser = new library.Parser();
    parser.setLanguage(python.language);
    const tree = parser.parse(doc.text)!;
    const value = tree.rootNode.descendantsOfType("true")[0]!;
    doc.text = `${doc.text.slice(0, value.startIndex)}False${doc.text.slice(value.endIndex)}`;
    tree.delete();
  },
};

describe("conformance kit", () => {
  it("testDialect python: the Python corpus round-trips byte-exact; astLibrary is web-tree-sitter", async () => {
    const fixture: DialectFixture<typeof expectedAstLibrary> = { dialect: baseDialect, samples: CORPUS, module: python, expectedAstLibrary, libraryExercise };
    await expect(testDialect(fixture)).resolves.toBeUndefined();
  });

  it("invalid Python fails parse, indentation errors included", () => {
    expect(() => parse("def f(:\n")).toThrow("invalid Python");
    expect(() => parse("class A:\npass\n")).toThrow("invalid Python");
  });

  it("testOpPack python: named ops are byte-exact, coalesce, split at a read boundary, and are idempotent", async () => {
    await expect(
      testOpPack({
        opPack: pythonOps,
        baseDialect: withOps(baseDialect, pythonOps),
        exercises: [
          {
            seed: '"""Orders."""\n\nclass Orders:\n    count = 0\n',
            chain: [
              { op: "addImport", args: ["logging"] },
              { op: "addBaseClass", args: ["Orders", "OrderStore", { from: "shop.ports" }] },
              { op: "addMember", args: ["Orders", "def total(self):\n    return self.count"] },
            ],
            expect:
              '"""Orders."""\n\nimport logging\nfrom shop.ports import OrderStore\n\nclass Orders(OrderStore):\n    count = 0\n\n    def total(self):\n        return self.count\n',
          },
          {
            seed: "\ufeffclass A: pass\r\n",
            chain: [{ op: "addMember", args: ["A", "x = 1"] }],
            expect: "\ufeffclass A:\r\n    pass\r\n    x = 1\r\n",
          },
        ],
      })
    ).resolves.toBeUndefined();
  });
});
