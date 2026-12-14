import { describe, expect, it } from "bun:test";
import { getAssignments } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/assignments.ts";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";
import { calls } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/queries.ts";

describe("calls lists the backtick operator as a call to shell_exec (A-265)", () => {
  it("gives the command as its one argument, a string when it holds no variable", () => {
    expect(calls(parse("<?php\n$o = `ls -la\\n`;\n"))).toEqual([
      { callee: "shell_exec", kind: "shell", name: "shell_exec", line: 2, column: 6, args: [{ text: "`ls -la\\n`", constant: true, value: "ls -la\n", kind: "string" }] },
    ]);
  });

  it("gives an interpolated command as interpolated and not constant", () => {
    expect(calls(parse("<?php\n`rm -rf {$dir} $x`;\n"))[0]!.args).toEqual([{ text: "`rm -rf {$dir} $x`", constant: false, kind: "interpolated" }]);
  });

  it("is found by the callee shell_exec, beside a written shell_exec call", () => {
    expect(calls(parse("<?php\nshell_exec('id');\nf(`id`);\n"), "shell_exec").map((call) => call.kind)).toEqual(["function", "shell"]);
  });

  it("makes a backtick a call where getAssignments and argument kinds classify a value", () => {
    expect(getAssignments(parse("<?php\n$o = `id`;\n"))[0]!.value.kind).toBe("call");
    expect(calls(parse("<?php\nf(`id`);\n"), "f")[0]!.args[0]!.kind).toBe("call");
  });
});
