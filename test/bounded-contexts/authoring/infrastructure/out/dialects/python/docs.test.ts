import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_ROOT } from "../../../../../../support/jsdoc-scan.ts";
import { extractSection } from "../../../../../../support/markdown-section.ts";
import { expectFile } from "./harness.ts";

const doc = readFileSync(join(PROJECT_ROOT, "docs/guides/python-dialect.md"), "utf-8");

describe("docs/guides/python-dialect.md — author guide", () => {
  it.each(["### `addImport(module, { name?, alias? })`", "### `addBaseClass(className, base, { from? })`", "### `addMember(className, source)`", "### `addParameter(target, name, { type?, default?, position? })`"])(
    "documents %s under its own heading",
    (heading) => {
      expect(() => extractSection(doc, heading)).not.toThrow();
    }
  );

  it("documents the files, the indentation rules and the escape hatch", () => {
    expect(extractSection(doc, "## Files")).toContain(".pyi");
    expect(extractSection(doc, "## Files")).toContain("Indentation counts");
    expect(extractSection(doc, "## Format preservation")).toContain("multi-line string");
    const hatch = extractSection(doc, "## The escape hatch: `.modify(fn)`");
    expect(hatch).toContain("astLibrary");
    expect(hatch).toContain("language");
  });

  it("the opening example produces the file the guide shows", async () => {
    await expectFile(
      'class SqlOrders:\n    """Orders stored in SQL."""\n',
      (h) => h.addBaseClass("SqlOrders", "OrderStore", { from: "app.ports" }).addMember("SqlOrders", "def total(self):\n    return 0"),
      'from app.ports import OrderStore\n\nclass SqlOrders(OrderStore):\n    """Orders stored in SQL."""\n\n    def total(self):\n        return 0\n'
    );
  });
});
