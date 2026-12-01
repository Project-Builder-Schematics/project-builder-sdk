import { describe, it, expect, spyOn } from "bun:test";
import * as aspnet from "../../../../../../../src/dialects/aspnet/index.ts";
import * as csharp from "../../../../../../../src/dialects/csharp/index.ts";
import { apply } from "./harness.ts";

const SOURCE = "using System;\nusing Shop.Data;\n\npublic class Orders\n{\n}\n";

describe("withTree and isValidCsharp on the public entries (#311)", () => {
  it("are exported by @pbuilder/sdk/csharp and re-exported by @pbuilder/sdk/aspnet", () => {
    expect(typeof csharp.withTree).toBe("function");
    expect(typeof csharp.isValidCsharp).toBe("function");
    expect(aspnet.withTree).toBe(csharp.withTree);
    expect(aspnet.isValidCsharp).toBe(csharp.isValidCsharp);
  });

  it("withTree answers a query inside inspect and leaves the file unchanged", async () => {
    let usings: string[] = [];
    const outcome = await apply(SOURCE, async (h) => {
      usings = await h.inspect((doc) =>
        csharp.withTree(doc.text, (root) => root.descendantsOfType("using_directive").map((node) => node!.text))
      );
    });
    expect(outcome.error).toBeUndefined();
    expect(usings).toEqual(["using System;", "using Shop.Data;"]);
    expect(outcome.modifies).toBe(0);
    expect(outcome.after).toBe(SOURCE);
  });

  it("withTree frees the tree after fn returns and after fn throws", () => {
    const freed = spyOn(csharp.astLibrary.Tree.prototype, "delete");
    try {
      expect(csharp.withTree(SOURCE, (root) => root.type)).toBe("compilation_unit");
      expect(freed).toHaveBeenCalledTimes(1);
      expect(() =>
        csharp.withTree(SOURCE, () => {
          throw new Error("query failed");
        })
      ).toThrow("query failed");
      expect(freed).toHaveBeenCalledTimes(2);
    } finally {
      freed.mockRestore();
    }
  });

  it("isValidCsharp is true for valid C# and false for a syntax error", () => {
    expect(csharp.isValidCsharp(SOURCE)).toBe(true);
    expect(csharp.isValidCsharp("public class A : UnknownBase\n{\n}\n")).toBe(true);
    expect(csharp.isValidCsharp("public class A {\n")).toBe(false);
  });
});
