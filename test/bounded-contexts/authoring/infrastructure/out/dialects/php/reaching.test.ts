import { describe, expect, it } from "bun:test";
import { calls } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/queries.ts";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";

// The first argument of the last `q(...)` call of the source.
const argument = (source: string) => calls(parse(source), "q").at(-1)!.args[0]!;
// The texts `reaching` lists for that argument, `undefined` when the field is left out (A-268).
const texts = (source: string) => argument(source).reaching?.map((value) => value.text);
const fn = (body: string, params = "$c") => `<?php\nfunction f(${params}) {\n${body}\n}\n`;
const branch = "$s = 'a';\nif ($c) {\n  $s = 'b';\n}";

describe("calls lists every value that can reach a variable argument (A-268)", () => {
  it("lists every plain assignment before the call in source order, with the shape of resolved", () => {
    expect(argument(fn(`${branch}\nq($s);`)).reaching).toEqual([
      { text: "'a'", constant: true, value: "a", kind: "string", line: 3, column: 1 },
      { text: "'b'", constant: true, value: "b", kind: "string", line: 5, column: 3 },
    ]);
    expect(texts(fn("$s = 'a';\ntry {\n  $s = 'b';\n} catch (E $e) {\n  [$s, $t] = pair();\n}\nq(sql: $s);"))).toEqual(["'a'", "'b'", "pair()"]);
  });

  it("keeps one element per assignment and none for a write after the call or around it", () => {
    expect(texts(fn("$s = false;\nif ($c) {\n  $s = false;\n}\nq($s);"))).toEqual(["false", "false"]);
    expect(texts(fn(`${branch}\nq($s);\n$s = 'c';`))).toEqual(["'a'", "'b'"]);
  });

  it("is absent when resolved is present, and an assignment that holds the call does not resolve it", () => {
    const arg = argument(fn("if ($c) {\n  $s = 'b';\n}\n$s = 'a';\nq($s);"));
    expect(arg.resolved?.text).toBe("'a'");
    expect("reaching" in arg).toBe(false);
    expect(calls(parse(fn("$s = 'a';\n$s = q($s);")), "q")[0]!.args[0]!.resolved?.text).toBe("'a'");
  });

  it("is left out, never partial, when any write is not a plain assignment", () => {
    for (const write of ["$s .= 'x';", "$s++;", "foreach ($c as $s) {}", "$r = &$s;", "unset($s);", "$f = function () use (&$s) { $s = 1; };"]) {
      expect(texts(fn(`${branch}\nif ($c) {\n  ${write}\n}\nq($s);`))).toBeUndefined();
    }
    expect(texts(fn(`global $s;\n${branch}\nq($s);`))).toBeUndefined();
    expect(texts(fn(`static $s;\n${branch}\nq($s);`))).toBeUndefined();
    expect(texts(fn(`${branch}\nq($s);\n$s .= 'c';`))).toBeUndefined();
  });

  it("is left out for a loop around the call, a parameter, a captured variable and a variable only branches assign", () => {
    expect(texts(fn("$s = 'a';\nforeach ($c as $x) {\n  q($s);\n  $s = 'b';\n}"))).toBeUndefined();
    expect(texts(fn(`${branch}\nq($s);`, "$s, $c"))).toBeUndefined();
    expect(texts(`<?php\n$f = function () use ($s) {\n  $s = 'a';\n  if (rand()) {\n    $s = 'b';\n  }\n  q($s);\n};\n`)).toBeUndefined();
    expect(texts(fn("if ($c) {\n  $s = 'a';\n} else {\n  $s = 'b';\n}\nq($s);"))).toBeUndefined();
  });

  it("is left out when another call takes the variable as a whole argument, except isset and empty", () => {
    for (const other of ["preg_match($re, $t, $s);", "$o->fill($s);", "new Box($s);", "q($s);"]) {
      expect(texts(fn(`${branch}\n${other}\nq($s);`))).toBeUndefined();
    }
    expect(texts(fn(`${branch}\nif (isset($s) && !empty($s)) {}\nq($s, $s);`))).toEqual(["'a'", "'b'"]);
  });

  it("is left out when the scope can write a variable without naming it", () => {
    for (const write of ["extract($c);", "\\extract($c);", "$$c = 1;", "${'s'} = 1;"]) {
      expect(texts(fn(`${branch}\n${write}\nq($s);`))).toBeUndefined();
    }
    expect(texts(`<?php\n${branch}\n$GLOBALS['x'] = 1;\nq($s);\n`)).toBeUndefined();
    expect(texts(`<?php\nfunction g($c) { extract($c); $$c = 1; }\n${branch}\nq($s);\n`)).toEqual(["'a'", "'b'"]);
  });
});
