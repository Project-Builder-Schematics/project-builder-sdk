import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/ast.ts";
import { calls } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/queries.ts";
import { PROJECT_ROOT } from "../../../../../../support/jsdoc-scan.ts";
import { extractSection } from "../../../../../../support/markdown-section.ts";

const queries = readFileSync(join(PROJECT_ROOT, "docs/guides/go-queries.md"), "utf-8");
const dialect = readFileSync(join(PROJECT_ROOT, "docs/guides/go-dialect.md"), "utf-8");

describe("docs/guides/go-queries.md", () => {
  it.each(["## `calls(callee?)`", "## `getAssignments()`", "## `getCompositeLiterals()`", "## `getImports()`", "## `getDeclarations()`", "## `getSelectors(selector?)`", "### `reaching`: every value a name argument can hold", "### Conversions come back too"])("documents %s under its own heading", (heading) => {
    expect(() => extractSection(queries, heading)).not.toThrow();
  });

  it("the conversion filter it shows keeps the real calls and drops type names and type literals", () => {
    const section = extractSection(queries, "### Conversions come back too");
    const literal = /const TYPE_LITERAL = (\/.*\/);/.exec(section)![1]!;
    const typeLiteral = new RegExp(literal.slice(1, -1));
    const predeclared = new Set([...section.matchAll(/"([a-z0-9]+)"/g)].map((match) => match[1]!));

    const source = parse("package p\n\nfunc f() {\n\tb := []byte(s)\n\tn := int(x)\n\tm := map[string]int(v)\n\th := md5.New()\n\tu := UserID(x)\n}\n");
    const found = calls(source).map((call) => call.callee);
    expect(found).toEqual(["[]byte", "int", "map[string]int", "md5.New", "UserID"]);
    expect(found.filter((callee) => !typeLiteral.test(callee) && !predeclared.has(callee))).toEqual(["md5.New", "UserID"]);
  });
});

describe("docs/guides/go-dialect.md", () => {
  it("documents the files, the queries and the escape hatch", () => {
    expect(extractSection(dialect, "## Files")).toContain("go.mod");
    expect(extractSection(dialect, "## Queries")).toContain("go-queries.md");
    const hatch = extractSection(dialect, "## The escape hatch: `.modify(fn)`");
    expect(hatch).toContain("astLibrary");
    expect(hatch).toContain("language");
  });

  it.each(["### `addImport(path, { name? })`", "### `addStructField(typeName, name, type, { tag? })`", "### `addFunction(source)`", "### `addMethod(typeName, source)`", "### `addType(source)`", "### `addStatement(funcOrMethod, source, { position? })`"])(
    "documents %s under its own heading",
    (heading) => {
      expect(() => extractSection(dialect, heading)).not.toThrow();
    }
  );
});
