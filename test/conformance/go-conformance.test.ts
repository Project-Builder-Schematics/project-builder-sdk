/** The Go dialect passes the conformance kit with the real parse/print pair, never a mock. */
import { describe, it, expect, setDefaultTimeout } from "bun:test";
import * as expectedAstLibrary from "web-tree-sitter";
import * as go from "../../src/dialects/go/index.ts";
import { defineDialect } from "../../src/bounded-contexts/authoring/domain/services/define-dialect.ts";
import { parse, print, type GoDocument } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/ast.ts";
import { testDialect, type DialectFixture } from "../../src/conformance/index.ts";

setDefaultTimeout(30000);

const dialect = defineDialect({ extensions: [".go"], ast: { parse, print }, ops: {} });

const LARGE_UNIT = "\tField0 int // generated\n";
const LARGE_SAMPLE = `package big\n\ntype Big struct {\n${LARGE_UNIT.repeat(Math.ceil((4 * 1024 * 1024) / LARGE_UNIT.length))}}\n`;

const CORPUS = [
  'package shop\n\nimport (\n\t"fmt"\n\tstr "strings"\n)\n\ntype Order struct {\n\tID int `json:"id"`\n}\n',
  "\ufeffpackage a\r\n\r\nfunc f() {\r\n\treturn\r\n}\r\n",
  "package a\n\nfunc (l *List[T]) Add(x T) {}\n",
  "// only a comment\npackage a",
  LARGE_SAMPLE,
];

const libraryExercise: DialectFixture<typeof expectedAstLibrary>["libraryExercise"] = {
  path: "library.go",
  seed: "package a\n\nfunc old() {}\n",
  expect: "package a\n\nfunc renamed() {}\n",
  modify(ast, library) {
    const doc = ast as GoDocument;
    const parser = new library.Parser();
    parser.setLanguage(go.language);
    const tree = parser.parse(doc.text)!;
    const name = tree.rootNode.descendantsOfType("identifier").find((node) => node.text === "old")!;
    doc.text = `${doc.text.slice(0, name.startIndex)}renamed${doc.text.slice(name.endIndex)}`;
    tree.delete();
  },
};

describe("conformance kit", () => {
  it("testDialect go: the Go corpus round-trips byte-exact; astLibrary is web-tree-sitter", async () => {
    const fixture: DialectFixture<typeof expectedAstLibrary> = { dialect, samples: CORPUS, module: go, expectedAstLibrary, libraryExercise };
    await expect(testDialect(fixture)).resolves.toBeUndefined();
  });

  it("invalid Go fails parse", () => {
    expect(() => parse("package a\n\nfunc f() {")).toThrow("invalid Go");
    expect(() => parse("func f() {}\n")).toThrow("invalid Go");
  });
});
