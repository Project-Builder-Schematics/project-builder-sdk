import { describe, expect, it } from "bun:test";
import { firstSyntaxError, syntaxError } from "../../src/platform/tree-sitter-error.ts";
import { withTree } from "../../src/dialects/php/index.ts";

describe("firstSyntaxError", () => {
  it("is undefined for a tree with no error", () => {
    expect(withTree("<?php\n$a = 1;\n", firstSyntaxError)).toBeUndefined();
  });

  it("gives the start of a missing node, counted from 1", () => {
    expect(withTree("<?php\n$a = 1\n$b = 2;", firstSyntaxError)).toEqual({ line: 2, column: 6 });
  });

  it("gives the first error in walk order when several follow", () => {
    expect(withTree("<?php\n$a = (;\n$b = 2\n$c = 3;", firstSyntaxError)).toEqual({ line: 2, column: 7 });
  });
});

describe("syntaxError", () => {
  it("carries the position and the invalid-language message", () => {
    const error = syntaxError("PHP", { line: 2, column: 6 });

    expect(error.message).toBe("invalid PHP");
    expect(error).toMatchObject({ position: { line: 2, column: 6 } });
  });

  it("carries no position key when there is none", () => {
    const error = syntaxError("Python", undefined);

    expect(error.message).toBe("invalid Python");
    expect(Object.keys(error)).not.toContain("position");
  });
});
