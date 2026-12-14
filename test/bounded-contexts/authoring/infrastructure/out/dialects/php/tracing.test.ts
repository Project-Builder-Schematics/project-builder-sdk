import { describe, expect, it } from "bun:test";
import { calls } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/queries.ts";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";

const resolvedOf = (source: string, argument = 0) => calls(parse(source), "q")[0]!.args[argument]!.resolved;

describe("calls resolves a variable argument in its scope (A-236)", () => {
  it("gives the read value, the kind and the place of the last plain assignment before the call", () => {
    expect(resolvedOf("<?php\nfunction f($id) {\n  $s = 'a';\n  $s = \"x $id\";\n  q($s);\n}\n")).toEqual({ text: '"x $id"', constant: false, kind: "interpolated", line: 4, column: 3 });
    expect(resolvedOf("<?php\nconst P = 'p';\n$s = P . 'x';\nq($s);\n")).toEqual({ text: "P . 'x'", constant: true, kind: "concatenation", line: 3, column: 1 });
  });

  it("gives each variable of a destructuring the whole right side", () => {
    expect(resolvedOf("<?php\n['id' => $a, 'n' => $b] = row();\nq($b);\n")).toEqual({ text: "row()", constant: false, kind: "call", line: 2, column: 21 });
  });

  it("goes one step: a variable on the right side is not followed", () => {
    expect(resolvedOf("<?php\n$a = 'x';\n$b = $a;\nq($b);\n")).toEqual({ text: "$a", constant: false, kind: "identifier", line: 3, column: 1 });
  });

  it.each([
    ["an assignment in a branch", "<?php\n$s = 'a';\nif ($c) { $s = 'b'; }\nq($s);\n"],
    ["an assignment that is itself in a branch", "<?php\nif ($c) { $s = 'a'; }\nq($s);\n"],
    ["a compound assignment", "<?php\n$s = 'a';\n$s .= $x;\nq($s);\n"],
    ["an increment", "<?php\n$s = 1;\n$s++;\nq($s);\n"],
    ["a reference on either side", "<?php\n$s = 'a';\n$r = &$s;\nq($s);\n"],
    ["a foreach", "<?php\n$s = 'a';\nforeach ($xs as $s) {}\nq($s);\n"],
    ["unset", "<?php\n$s = 'a';\nunset($s);\nq($s);\n"],
    ["a closure that captures by reference", "<?php\n$s = 'a';\n$f = function () use (&$s) { $s = 'b'; };\nq($s);\n"],
    ["a loop around the call that writes later", "<?php\n$s = 'a';\nwhile ($c) { q($s); $s = 'b'; }\n"],
    ["no assignment in the scope", "<?php\nfunction f($s) { q($s); }\n"],
    ["an assignment in another function", "<?php\n$s = 'a';\nfunction f() { q($s); }\n"],
    ["$this", "<?php\nclass A { function f() { $this = 1; q($this); } }\n"],
  ])("gives no resolved after %s", (_, source) => {
    expect(resolvedOf(source)).toBeUndefined();
  });

  it("ignores an assignment after the call and one in a closure that captures by value", () => {
    expect(resolvedOf("<?php\n$s = 'a';\n$f = function () use ($s) { $s = 'b'; };\nq($s);\n$s = 'c';\n")).toEqual({ text: "'a'", constant: true, value: "a", kind: "string", line: 2, column: 1 });
  });

  it("leaves an argument that is not a plain variable without resolved", () => {
    expect(calls(parse("<?php\n$s = 'a';\nq($s . 'b', $o->s);\n"), "q")[0]!.args.map((arg) => arg.resolved)).toEqual([undefined, undefined]);
  });
});
