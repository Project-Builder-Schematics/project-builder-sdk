import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_ROOT } from "../../../../../../support/jsdoc-scan.ts";
import { extractSection } from "../../../../../../support/markdown-section.ts";

const read = (name: string): string => readFileSync(join(PROJECT_ROOT, "docs/guides", name), "utf-8");

describe("docs/guides/php-dialect.md and php-queries.md — author guides", () => {
  it("documents the files, the grammar choice and the escape hatch", () => {
    const doc = read("php-dialect.md");
    expect(extractSection(doc, "## Files")).toContain(".phtml");
    expect(extractSection(doc, "### Why the `php` grammar")).toContain("php_only");
    const hatch = extractSection(doc, "## The escape hatch: `.modify(fn)`");
    expect(hatch).toContain("astLibrary");
    expect(hatch).toContain("isValidPhp");
  });

  it.each([
    "### `addUse(name, { function?, const?, alias? })`",
    "### `addBaseType(typeName, base, { from? })`",
    "### `addInterface(typeName, interface, { from? })`",
    "### `addMember(typeName, source)`",
    "### `addConstructorParameter(typeName, name, type, { from?, visibility?, readonly? })`",
    "## Importing with `from`",
    "## Format preservation",
  ])("php-dialect.md documents %s under its own heading", (heading) => {
    expect(() => extractSection(read("php-dialect.md"), heading)).not.toThrow();
  });

  it.each(["## `calls(callee?)`", "## `getUses()`", "## `getTypes()`", "## `getAssignments()`", "### Read values"])("documents %s under its own heading", (heading) => {
    expect(() => extractSection(read("php-queries.md"), heading)).not.toThrow();
  });
});
