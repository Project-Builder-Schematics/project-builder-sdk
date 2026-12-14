import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";
import { calls } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/queries.ts";
import { getAssignments } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/assignments.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const args = (source: string) => json(calls(parse(source), "f")[0]!.args);
const read = (source: string) => args(source).map((arg) => (arg.constant ? (arg.value ?? "concatenation") : "?"));

describe("define() constants (A-237)", () => {
  it("a define at the top level resolves the bare name and the name written with a leading backslash", () => {
    expect(args("<?php\ndefine('API', '/api');\nf(API, \\API, API . '/x');\n")).toEqual([
      { text: "API", constant: true, value: "/api", kind: "identifier" },
      { text: "\\API", constant: true, value: "/api", kind: "identifier" },
      { text: "API . '/x'", constant: true, kind: "concatenation" },
    ]);
  });

  it("a define in a namespace counts, with the function written in any case or with a leading backslash", () => {
    expect(read("<?php\nnamespace App;\nDEFINE('A', 1);\n\\define('B', 'b');\nf(A, B);\n")).toEqual([1, "b"]);
    expect(read("<?php\nnamespace App { define('A', 2); }\nnamespace Other { f(A); }\n")).toEqual([2]);
  });

  it("a define in a function, a branch or a loop is not read", () => {
    const source = "<?php\nfunction g() { define('A', 1); }\nif ($x) { define('B', 2); }\nif (!defined('C')) { define('C', 3); }\nforeach ($y as $z) { define('D', 4); }\nf(A, B, C, D);\n";
    expect(read(source)).toEqual(["?", "?", "?", "?"]);
  });

  it("a define with a third argument, a named argument, a variable name or a value that is not constant is not read", () => {
    const source = "<?php\ndefine('A', 1, true);\ndefine(name: 'B', value: 2);\ndefine($n, 3);\ndefine('C', $v);\ndefine('D');\nf(A, B, C, D);\n";
    expect(read(source)).toEqual(["?", "?", "?", "?"]);
  });

  it("a define follows a value that is itself constant, and a name is case sensitive", () => {
    expect(read("<?php\ndefine('A', 'x');\ndefine('B', A . 'y');\nf(B, a);\n")).toEqual(["concatenation", "?"]);
  });

  it("the first declaration in the file wins between a const and a define of the same name", () => {
    expect(read("<?php\ndefine('A', 'd');\nconst A = 'c';\nconst B = 'c';\ndefine('B', 'd');\nf(A, B);\n")).toEqual(["d", "c"]);
  });

  it("a define does not resolve a class constant, and a cycle through a define ends", () => {
    expect(read("<?php\ndefine('A', 1);\nclass C { function m() { f(self::A, C::A); } }\n")).toEqual(["?", "?"]);
    expect(read("<?php\ndefine('A', B);\ndefine('B', A);\nf(A, B);\n")).toEqual(["?", "?"]);
  });

  it("getAssignments still lists every define, whatever its place", () => {
    const names = getAssignments(parse("<?php\ndefine('A', 1);\nfunction g() { define('B', 2); }\n")).map((entry) => entry.name);
    expect(names).toEqual(["A", "B"]);
  });
});

describe("class constants through parent, a class name and inheritance (A-237)", () => {
  it("parent::NAME resolves through the extends of the type that holds it, along the chain", () => {
    const source = "<?php\nclass A { const X = 'a'; const Y = 'ay'; }\nclass B extends A { const Y = 'by'; }\nclass C extends B { function m() { f(parent::X, parent::Y, self::X, static::X); } }\n";
    expect(args(source)).toEqual([
      { text: "parent::X", constant: true, value: "a", kind: "other" },
      { text: "parent::Y", constant: true, value: "by", kind: "other" },
      { text: "self::X", constant: true, value: "a", kind: "other" },
      { text: "static::X", constant: false, kind: "other" },
    ]);
  });

  it("parent::NAME is not read when the type has no parent, the parent is not declared in the file, or the parent has no such constant", () => {
    const source = "<?php\nclass A { function m() { f(parent::X); } }\nclass B extends Missing { function m() { f(parent::X); } }\nclass C extends A { function m() { f(parent::Z); } }\n";
    expect(calls(parse(source), "f").map((call) => call.args[0]!.constant)).toEqual([false, false, false]);
  });

  it("Other::NAME resolves to the one type of the file with that name, ignoring case", () => {
    const source = "<?php\nclass Cfg { const KEY = 'k'; const TWO = self::KEY . '2'; }\nclass A { function m() { f(Cfg::KEY, cfg::TWO, \\Cfg::KEY, Cfg::NOPE, Gone::KEY); } }\n";
    expect(read(source)).toEqual(["k", "concatenation", "k", "?", "?"]);
  });

  it("Other::NAME follows the namespace and the use statements of the file", () => {
    const source =
      "<?php\nnamespace App\\Conf { class Cfg { const KEY = 'conf'; } }\nnamespace App\\Other { class Cfg { const KEY = 'other'; } }\nnamespace App\\Use {\n  use App\\Conf\\Cfg as C;\n  use App\\Other\\Cfg;\n  class A { function m() { f(C::KEY, Cfg::KEY, \\App\\Conf\\Cfg::KEY, \\App\\Other\\Cfg::KEY, App\\Conf\\Cfg::KEY, Missing::KEY); } }\n}\n";
    expect(read(source)).toEqual(["conf", "other", "conf", "other", "?", "?"]);
  });

  it("Other::NAME is not read when two types of the file match, or the written name needs more than the file", () => {
    const twice = "<?php\nnamespace A { class Cfg { const K = 'a'; } }\nnamespace B { class Cfg { const K = 'b'; } }\nnamespace C { f(\\A\\Cfg::K, Cfg::K); }\n";
    expect(read(twice)).toEqual(["a", "?"]);
    const same = "<?php\nclass Cfg { const K = 'a'; }\nclass cfg { const K = 'b'; }\nf(Cfg::K);\n";
    expect(read(same)).toEqual(["?"]);
    expect(read("<?php\nfunction g() { class Cfg { const K = 'a'; } }\nf(Cfg::K);\n")).toEqual(["?"]);
  });

  it("a constant a class inherits resolves from its parents and then from the interfaces of the file", () => {
    const source =
      "<?php\ninterface I { const V = 'i'; }\ninterface J extends I {}\nclass P { const W = 'p'; }\nclass C extends P implements J { function m() { f(self::V, self::W, C::V, C::W); } }\nenum E: string implements I { case A = 'a'; }\nf(E::V);\n";
    expect(read(source).concat(read("<?php\ninterface I { const V = 'i'; }\nenum E: string implements I { case A = 'a'; }\nf(E::V);\n"))).toEqual(["i", "p", "i", "p", "i"]);
  });

  it("a constant the nearest type declares hides the one it inherits, and static::NAME stays on the type that holds it", () => {
    const source = "<?php\nclass P { const X = 'p'; }\nclass C extends P { const X = 'c'; function m() { f(self::X, parent::X, static::X, C::X, P::X); } }\n";
    expect(read(source)).toEqual(["c", "p", "c", "c", "p"]);
  });

  it("a cycle through the heritage or through the values ends without a value", () => {
    const heritage = "<?php\nclass A extends B { function m() { f(self::X, parent::X); } }\nclass B extends A {}\n";
    expect(read(heritage)).toEqual(["?", "?"]);
    const values = "<?php\nclass A { const X = B::Y; }\nclass B { const Y = A::X; }\nf(A::X);\n";
    expect(read(values)).toEqual(["?"]);
    const loop = "<?php\ninterface I extends J {}\ninterface J extends I {}\nclass C implements I { function m() { f(self::Z); } }\n";
    expect(read(loop)).toEqual(["?"]);
  });

  it("an anonymous class is its own type: self::NAME reads its constants and never the ones of the class around it", () => {
    const source = "<?php\nclass A { const X = 'a'; function m() { return new class extends A { const Y = 'y'; function n() { f(self::X, self::Y, parent::X); } }; } }\n";
    expect(read(source)).toEqual(["a", "y", "a"]);
    const outer = "<?php\nclass A { const X = 'a'; function m() { return new class { function n() { f(self::X); } }; } }\n";
    expect(read(outer)).toEqual(["?"]);
  });
});

describe("heredoc and nowdoc read values (A-238)", () => {
  const doc = (literal: string) => args(`<?php\nf(${literal});\n`)[0]!;

  it("a heredoc without interpolation and a nowdoc are constant, their value the body without the final newline", () => {
    expect(doc("<<<EOT\nhello\nworld\nEOT")).toEqual({ text: "<<<EOT\nhello\nworld\nEOT", constant: true, value: "hello\nworld", kind: "string" });
    expect(doc("<<<'EOT'\nraw $x \\n\nEOT")).toMatchObject({ constant: true, value: "raw $x \\n", kind: "string" });
    expect(doc('<<<"EOT"\nquoted\nEOT')).toMatchObject({ constant: true, value: "quoted" });
  });

  it("an empty heredoc is the empty string, and a blank line before the marker stays", () => {
    expect(doc("<<<EOT\nEOT")).toMatchObject({ constant: true, value: "" });
    expect(doc("<<<EOT\n\nEOT")).toMatchObject({ constant: true, value: "" });
    expect(doc("<<<EOT\na\n\nEOT")).toMatchObject({ constant: true, value: "a\n" });
  });

  it("a heredoc decodes escapes like a double-quoted string, except that a double quote needs no escape, and a nowdoc decodes nothing", () => {
    expect(doc("<<<EOT\na\\tb \\x41 \\u{1F600} \\$x \\\\ \\\"q\\\"\nEOT")).toMatchObject({ value: 'a\tb A 😀 $x \\ \\"q\\"' });
    expect(doc("<<<'EOT'\na\\tb \\x41\nEOT")).toMatchObject({ value: "a\\tb \\x41" });
  });

  it("the indentation of the closing marker is removed from every line of the body", () => {
    expect(doc("<<<EOT\n    a\n      b\n\n    c\n    EOT")).toMatchObject({ constant: true, value: "a\n  b\n\nc" });
    expect(doc("<<<'EOT'\n\t\ta\n\t\t\tb\n\t\tEOT")).toMatchObject({ constant: true, value: "a\n\tb" });
    expect(doc("<<<EOT\n    a\n  \n    EOT")).toMatchObject({ constant: true, value: "a\n" });
  });

  it("a body line indented less than the closing marker, or with the other whitespace character, is not constant", () => {
    expect(doc("<<<EOT\n  a\n    EOT")).toEqual({ text: "<<<EOT\n  a\n    EOT", constant: false, kind: "other" });
    expect(doc("<<<'EOT'\n  a\n    EOT")).toMatchObject({ constant: false, kind: "other" });
    expect(doc("<<<EOT\n\ta\n    EOT")).toMatchObject({ constant: false });
    expect(doc("<<<EOT\n    a\n\tEOT")).toMatchObject({ constant: false });
  });

  it("a heredoc that interpolates is not constant and stays interpolated", () => {
    expect(doc("<<<EOT\nhi $x\nEOT")).toMatchObject({ constant: false, kind: "interpolated" });
    expect(doc("<<<EOT\nhi {$x->y}\nEOT")).toMatchObject({ constant: false, kind: "interpolated" });
  });

  it("a heredoc joins a concatenation, resolves through a const and gives a getAssignments string", () => {
    expect(doc("<<<EOT\na\nEOT . 'b'")).toMatchObject({ constant: true, kind: "string" });
    expect(args("<?php\nconst Q = <<<SQL\n  select 1\n  SQL;\nf(Q);\n")[0]).toMatchObject({ constant: true, value: "select 1", kind: "identifier" });
    const entries = getAssignments(parse("<?php\n$a = <<<EOT\n  x\n  EOT;\n$b = <<<'EOT'\n$y\nEOT;\n$c = <<<EOT\n$y\nEOT;\n$d = <<<EOT\n    x\n  EOT;\n"));
    expect(json(entries.map((entry) => entry.value.kind))).toEqual(["string", "string", "interpolated", "string"]);
    expect(entries.map((entry) => entry.value.string)).toEqual(["x", "$y", undefined, "  x"]);
  });
});
