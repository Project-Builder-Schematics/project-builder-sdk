import { describe, expect, it } from "bun:test";
import { DialectParseError } from "../../../../../src/commons/index.ts";
import * as aspnet from "../../../../../src/dialects/aspnet/index.ts";
import * as csharp from "../../../../../src/dialects/csharp/index.ts";
import * as go from "../../../../../src/dialects/go/index.ts";
import * as php from "../../../../../src/dialects/php/index.ts";
import * as python from "../../../../../src/dialects/python/index.ts";
import * as typescript from "../../../../../src/dialects/typescript/index.ts";
import { runFactoryForTest } from "../../../../../src/testing/index.ts";

type Dialect = { find(path: string): { calls(name?: string): Promise<unknown> } };

async function refusal(dialect: Dialect, path: string, content: string): Promise<DialectParseError> {
  let caught: unknown;
  await runFactoryForTest(
    async () => {
      try {
        await dialect.find(path).calls();
      } catch (error) {
        caught = error;
      }
    },
    undefined,
    { seed: { [path]: content } }
  );
  expect(caught).toBeInstanceOf(DialectParseError);
  return caught as DialectParseError;
}

describe("the position of the first syntax error in a refused file (A-232)", () => {
  it.each([
    ["php", php, "a.php", "<?php\n$a = 1\n$b = 2;", 2, 6],
    ["python", python, "a.py", "def f(:\n    return 1", 1, 7],
    ["go", go, "a.go", "package main\n\nfunc main() {\n\tx := \n}", 4, 6],
    ["csharp", csharp, "A.cs", "class A {\n    void F( {\n}", 2, 5],
    ["aspnet", aspnet, "A.cs", "class A {\n    void F( {\n}", 2, 5],
  ] as const)("%s gives line and column counted from 1, with the message and path unchanged", async (_name, dialect, path, content, line, column) => {
    const error = await refusal(dialect as Dialect, path, content);

    expect(error.path).toBe(path);
    expect(error.message).toBe(`dialect operation failed: could not parse "${path}"`);
    expect(error.line).toBe(line);
    expect(error.column).toBe(column);
  });

  it("leaves the position out when the tree shows no error, as for Python indentation CPython rejects", async () => {
    const error = await refusal(python, "a.py", "x = 1\n    y = 2\n");

    expect(error.path).toBe("a.py");
    expect(Object.keys(error)).not.toContain("line");
    expect(Object.keys(error)).not.toContain("column");
    expect(error.line).toBeUndefined();
    expect(error.column).toBeUndefined();
  });

  it("leaves the position out for a Dialect that does not parse with tree-sitter", async () => {
    const error = await refusal(typescript, "a.ts", "const r = /unterminated");

    expect(error.path).toBe("a.ts");
    expect(Object.keys(error)).not.toContain("line");
    expect(Object.keys(error)).not.toContain("column");
  });
});
