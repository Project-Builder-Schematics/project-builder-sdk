import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";
import { getAssignments } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/assignments.ts";
import { apply } from "./harness.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const assignments = (source: string) => json(getAssignments(parse(source)));
const brief = (source: string) => assignments(source).map(({ kind, target, name }) => `${kind} ${target} ${name}`);

describe("getAssignments (A-230)", () => {
  it("lists a variable, a property and a key, in the order a walk meets the targets, with line and column of the target", () => {
    const source = "<?php\n$a = 1;\n$this->b = 2;\nConfig::$c = 3;\n$d['e'] = 4;\n$d[7] = 5;\n$d[$k] = 6;\n";
    expect(assignments(source)).toEqual([
      { kind: "variable", target: "$a", name: "a", value: { kind: "number", text: "1" }, line: 2, column: 1 },
      { kind: "property", target: "$this->b", name: "b", value: { kind: "number", text: "2" }, line: 3, column: 1 },
      { kind: "property", target: "Config::$c", name: "c", value: { kind: "number", text: "3" }, line: 4, column: 1 },
      { kind: "key", target: "$d['e']", name: "e", value: { kind: "number", text: "4" }, line: 5, column: 1 },
      { kind: "key", target: "$d[7]", name: "7", value: { kind: "number", text: "5" }, line: 6, column: 1 },
      { kind: "key", target: "$d[$k]", name: "$k", value: { kind: "number", text: "6" }, line: 7, column: 1 },
    ]);
  });

  it("lists const declarations at the top level, in a namespace and in a type, and define() with a quoted name", () => {
    const source = "<?php\nnamespace A { const X = 1; }\nclass C { const Y = 2, Z = 3; }\ndefine('D', 4);\n\\define(\"E\", 5);\ndefine($n, 6);\ndefine('F');\n";
    expect(assignments(source)).toEqual([
      { kind: "constant", target: "X", name: "X", value: { kind: "number", text: "1" }, line: 2, column: 21 },
      { kind: "constant", target: "Y", name: "Y", value: { kind: "number", text: "2" }, line: 3, column: 17 },
      { kind: "constant", target: "Z", name: "Z", value: { kind: "number", text: "3" }, line: 3, column: 24 },
      { kind: "constant", target: "'D'", name: "D", value: { kind: "number", text: "4" }, line: 4, column: 8 },
      { kind: "constant", target: '"E"', name: "E", value: { kind: "number", text: "5" }, line: 5, column: 9 },
    ]);
  });

  it("lists a property declared with a default and a promoted parameter with a default, not the rest", () => {
    const source = "<?php\nclass C {\n  public $a = 1;\n  public $b;\n  static $c = 'x', $d;\n  function __construct(private $e = 2, private $f, $g = 3) {}\n  function m($h = 4) {}\n}\nenum S: string { case A = 'a'; }\n";
    expect(brief(source)).toEqual(["property $a a", "property $c c", "property $e e"]);
  });

  it("lists each element of an array literal written with =>, at any depth, and not an element without a key", () => {
    const source = "<?php\nf(['a' => 1, 2, 'n' => ['b' => 3], 4 => 5, K => 6, ...$x]);\n";
    expect(brief(source)).toEqual(["key 'a' a", "key 'n' n", "key 'b' b", "key 4 4", "key K K"]);
    expect(assignments(source).map((entry) => entry.value.kind)).toEqual(["number", "other", "number", "number", "number"]);
  });

  it("gives every target of a destructuring the whole right-hand value, in the order of its targets", () => {
    const source = "<?php\n[$a, , $b] = f();\n['id' => $id, 'p' => [$x, $this->y]] = $row;\nlist($c, list($d)) = g();\nlist('k' => $e) = h();\n";
    expect(brief(source)).toEqual(["variable $a a", "variable $b b", "variable $id id", "variable $x x", "property $this->y y", "variable $c c", "variable $d d", "variable $e e"]);
    expect(assignments(source)[0]!.value).toEqual({ kind: "call", text: "f()" });
    expect(assignments(source)[3]!.value).toEqual({ kind: "identifier", text: "$row" });
  });

  it("lists neither a compound assignment, an assignment by reference, a foreach variable nor an element appended", () => {
    const source = "<?php\n$a .= 'x';\n$b ??= 1;\n$c = &$d;\n[$e, &$f] = g();\nforeach ($rows as $k => $row) {}\nforeach ($rows as [$m]) {}\n$list[] = 1;\n$h = ['k' => &$i];\n";
    expect(brief(source)).toEqual(["variable $e e", "variable $h h"]);
  });

  it("walks an assignment before the targets inside its value, and a nested assignment after", () => {
    expect(brief("<?php\n$a = ['k' => $b = 1];\n")).toEqual(["variable $a a", "key 'k' k", "variable $b b"]);
  });

  it("names a key by the value of its literal, else by its text, and skips a dynamic variable", () => {
    expect(brief("<?php\n$a = ['x\\ty' => 1, 1_0 => 2, PREFIX => 3, \"a$b\" => 4];\n").slice(1)).toEqual(["key 'x\\ty' x\\ty", "key 1_0 10", "key PREFIX PREFIX", 'key "a$b" "a$b"']);
    expect(brief("<?php\n$$x = 1;\n")).toEqual([]);
  });

  it("omits nothing it should keep: no entry holds an undefined or null field", () => {
    const [entry] = getAssignments(parse("<?php\n$a = 1;\n"));
    expect(Object.keys(entry!)).toEqual(["kind", "target", "name", "value", "line", "column"]);
    expect(Object.keys(entry!.value)).toEqual(["kind", "text"]);
  });

  it("returns [] for a file with nothing assigned", () => {
    expect(assignments("<?php\nclass A {}\n")).toEqual([]);
  });

  it("is a query: the handle returns plain data and leaves the file as it is", async () => {
    let names: string[] = [];
    const outcome = await apply("<?php\n$a = 'x';\n", async (h) => {
      names = (await h.getAssignments()).map((entry) => `${entry.kind}:${entry.name}:${entry.value.string}`);
    });
    expect(outcome.error).toBeUndefined();
    expect(names).toEqual(["variable:a:x"]);
    expect(outcome.modifies).toBe(0);
  });
});

describe("the value of an assignment (A-231)", () => {
  const kindOf = (value: string) => assignments(`<?php\n$v = ${value};\n`)[0]!.value;

  it.each([
    ["'it\\'s'", "string"],
    ['"plain"', "string"],
    ["'a' . 1 . \"b\"", "string"],
    ["1.5e3", "number"],
    ["+7", "number"],
    ["-3", "number"],
    ["FALSE", "boolean"],
    ["true", "boolean"],
    ["NULL", "null"],
    ['"id=$id"', "interpolated"],
    ['"{$user->name}"', "interpolated"],
    ["$a . 'b'", "concatenation"],
    ["PREFIX . 'x'", "concatenation"],
    ["'a' . -1", "concatenation"],
    ["('a' . 'b') . 'c'", "concatenation"],
    ["sprintf('%s', $a)", "call"],
    ["$db->dsn()", "call"],
    ["$db?->dsn()", "call"],
    ["Config::get('key')", "call"],
    ["new Secret()", "call"],
    ["$pw", "identifier"],
    ["PREFIX", "identifier"],
    ["\\App\\VERSION", "identifier"],
    ["self::KEY", "other"],
    ["[1, 2]", "other"],
    ["1 + 2", "other"],
    ["-$a", "other"],
    ["fn() => 1", "other"],
    ["$a ?? 'x'", "other"],
  ])("classifies %s as %s", (value, kind) => {
    expect<string>(kindOf(value).kind).toBe(kind);
  });

  it("carries the source text, and string holds the decoded or joined value only for kind string", () => {
    expect(kindOf("'it\\'s'")).toEqual({ kind: "string", text: "'it\\'s'", string: "it's" });
    expect(kindOf('"a\\tb"')).toEqual({ kind: "string", text: '"a\\tb"', string: "a\tb" });
    expect(kindOf("'a' . 1 . \"b\"")).toEqual({ kind: "string", text: "'a' . 1 . \"b\"", string: "a1b" });
    expect(kindOf("1_000")).toEqual({ kind: "number", text: "1_000" });
  });

  it("reads a heredoc as interpolated when it holds a variable, and a heredoc without one or a nowdoc as string", () => {
    expect(kindOf("<<<EOT\nhi $x\nEOT").kind).toBe("interpolated");
    expect(kindOf("<<<EOT\nhi {$x->y}\nEOT").kind).toBe("interpolated");
    expect(kindOf("<<<EOT\nhi\nEOT")).toEqual({ kind: "string", text: "<<<EOT\nhi\nEOT", string: "hi" });
    expect(kindOf("<<<'EOT'\nhi $x\nEOT")).toEqual({ kind: "string", text: "<<<'EOT'\nhi $x\nEOT", string: "hi $x" });
  });

  it("does not resolve a named constant, even when the file defines it as a string", () => {
    const entries = assignments("<?php\nconst PREFIX = 'api';\n$v = PREFIX . 'x';\n$w = PREFIX;\n");
    expect(entries[0]!.value).toEqual({ kind: "string", text: "'api'", string: "api" });
    expect(entries.slice(1).map((entry) => entry.value.kind)).toEqual(["concatenation", "identifier"]);
  });
});
