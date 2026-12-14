import { describe, it, expect, spyOn } from "bun:test";
import * as php from "../../../../../../../src/dialects/php/index.ts";
import { apply } from "./harness.ts";

const SOURCE = "<?php\n\nnamespace Shop;\n\nuse Psr\\Clock;\n\nclass Orders\n{\n}\n";

describe("withTree and isValidPhp on the public entry", () => {
  it("withTree answers a query inside inspect and leaves the file unchanged", async () => {
    let uses: string[] = [];
    const outcome = await apply(SOURCE, async (h) => {
      uses = await h.inspect((doc) => php.withTree(doc.text, (root) => root.descendantsOfType("namespace_use_declaration").map((node) => node!.text)));
    });
    expect(outcome.error).toBeUndefined();
    expect(uses).toEqual(["use Psr\\Clock;"]);
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(SOURCE);
  });

  it("withTree frees the tree after fn returns and after fn throws", () => {
    const freed = spyOn(php.astLibrary.Tree.prototype, "delete");
    try {
      expect(php.withTree(SOURCE, (root) => root.type)).toBe("program");
      expect(freed).toHaveBeenCalledTimes(1);
      expect(() =>
        php.withTree(SOURCE, () => {
          throw new Error("query failed");
        })
      ).toThrow("query failed");
      expect(freed).toHaveBeenCalledTimes(2);
    } finally {
      freed.mockRestore();
    }
  });

  it("isValidPhp accepts trailing HTML and an unknown class, and rejects a syntax error", () => {
    expect(php.isValidPhp(SOURCE)).toBe(true);
    expect(php.isValidPhp("<?php\nclass A extends UnknownBase {}\n?>\n<p>footer</p>\n")).toBe(true);
    expect(php.isValidPhp("<?php\nclass A {\n")).toBe(false);
  });

  it("a file that is not valid PHP fails the factory and is left as it is", async () => {
    const source = "<?php\nclass A {\n";
    const outcome = await apply(source, (h) => h.getTypes());
    expect(outcome.error?.message).toContain('could not parse "a.php"');
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(source);
  });
});
