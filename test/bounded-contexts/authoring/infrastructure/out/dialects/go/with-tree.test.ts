import { describe, it, expect, spyOn } from "bun:test";
import * as go from "../../../../../../../src/dialects/go/index.ts";
import { apply } from "./harness.ts";

const SOURCE = 'package shop\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hi")\n}\n';

describe("the go entry (A-205)", () => {
  it("withTree answers a query inside inspect and leaves the file unchanged", async () => {
    let imports: string[] = [];
    const outcome = await apply(SOURCE, async (h) => {
      imports = await h.inspect((doc) => go.withTree(doc.text, (root) => root.descendantsOfType("import_spec").map((node) => node!.text)));
    });
    expect(outcome.error).toBeUndefined();
    expect(imports).toEqual(['"fmt"']);
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(SOURCE);
  });

  it("withTree frees the tree after fn returns and after fn throws", () => {
    const freed = spyOn(go.astLibrary.Tree.prototype, "delete");
    try {
      expect(go.withTree(SOURCE, (root) => root.type)).toBe("source_file");
      expect(freed).toHaveBeenCalledTimes(1);
      expect(() =>
        go.withTree(SOURCE, () => {
          throw new Error("query failed");
        })
      ).toThrow("query failed");
      expect(freed).toHaveBeenCalledTimes(2);
    } finally {
      freed.mockRestore();
    }
  });

  it("isValidGo is false for a syntax error and for a missing package clause", () => {
    expect(go.isValidGo(SOURCE)).toBe(true);
    expect(go.isValidGo("package a\n\nvar x Unknown\n")).toBe(true);
    expect(go.isValidGo("package a\n\nfunc f() {\n")).toBe(false);
    expect(go.isValidGo("func f() {}\n")).toBe(false);
  });

  it("find accepts a `.go` path with a stem and rejects go.mod, go.sum and a bare `.go`", () => {
    expect(() => go.find("main.go")).not.toThrow();
    for (const path of ["go.mod", "go.sum", ".go", "main.gox", "main.go.txt"]) expect(() => go.find(path)).toThrow();
  });

  it("a file that is not valid Go fails the factory and is left as it is", async () => {
    for (const source of ["package a\n\nfunc f() {", "func f() {}\n"]) {
      const outcome = await apply(source, (h) => h.inspect((doc) => doc.text));
      expect(outcome.error).toBeInstanceOf(Error);
      expect(outcome.error!.message).toContain('could not parse "a.go"');
      expect(outcome.after).toBe(source);
    }
  });

  it("a query reads the file through the handle and leaves it unchanged", async () => {
    let found: unknown;
    const outcome = await apply(SOURCE, async (h) => {
      found = await h.getImports();
    });
    expect(outcome.error).toBeUndefined();
    expect(found).toEqual([{ path: "fmt", line: 3, column: 8 }]);
    expect(outcome.modifies).toBe(0);
  });

  it(".modify edits the live document", async () => {
    const outcome = await apply(SOURCE, (h) =>
      h.modify((doc) => {
        doc.text = doc.text.replace("hi", "bye");
      })
    );
    expect(outcome.error).toBeUndefined();
    expect(outcome.content).toBe(SOURCE.replace("hi", "bye"));
  });
});
