import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/ast.ts";
import { calls, getTypes, getUses } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/php/queries.ts";
import { apply } from "./harness.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const argsOf = (source: string) => json(calls(parse(source)).map((call) => call.args));

describe("read values (A-200)", () => {
  it("decodes single-quoted, double-quoted and numeric literals", () => {
    const source = "<?php\nf('it\\'s \\\\ \\n', \"tab\\t\\x41\\u{1F600}\\$x\", 017, 0o17, 0x1F, 0b11, 1_000, 1.5e3);\n";
    expect(argsOf(source)[0]!.map((arg) => arg.value)).toEqual(["it's \\ \\n", "tab\tA😀$x", 15, 15, 31, 3, 1000, 1500]);
  });

  it("resolves a bare name and self::NAME to a const of the file, the first declaration winning", () => {
    const source = "<?php\nconst A = 'one';\nconst A = 'two';\nclass C { const B = 2; function m() { f(A, self::B, static::B, parent::B, C::B); } }\n";
    expect(argsOf(source)[0]).toEqual([
      { text: "A", constant: true, value: "one" },
      { text: "self::B", constant: true, value: 2 },
      { text: "static::B", constant: true, value: 2 },
      { text: "parent::B", constant: false },
      { text: "C::B", constant: false },
    ]);
  });

  it("self::NAME resolves in the type that holds it, and a bare name never reads a class constant", () => {
    const source = "<?php\nclass A { const X = 'a'; }\nclass B { const X = 'b'; function f() { g(self::X, X); } }\n";
    expect(argsOf(source)[0]).toEqual([
      { text: "self::X", constant: true, value: "b" },
      { text: "X", constant: false },
    ]);
  });

  it("keeps an escape it cannot decode as written, and never throws on one", () => {
    const source = '<?php\nf("\\u{110000}", "\\x", "\\xZ");\n';
    expect(argsOf(source)[0]!.map((arg) => arg.value)).toEqual(["\\u{110000}", "\\x", "\\xZ"]);
  });

  it("a concatenation of constants is constant; an interpolation, a heredoc, a cycle or a call is not", () => {
    const source = "<?php\nconst X = Y;\nconst Y = X;\nf(('a' . 'b') . 'c', \"a{$b}\", <<<EOT\nhi\nEOT, X, g());\n";
    expect(argsOf(source)[0]!.map((arg) => arg.constant)).toEqual([true, false, false, false, false]);
  });
});

describe("calls (A-201)", () => {
  it("returns nullsafe, static and anonymous-class calls, with named and spread arguments", () => {
    const source = "<?php\n$a?->find(id: 1);\nparent::__construct(...$rest);\nnew class(1) {};\nnew Foo;\n\\md5('x');\n";
    expect(json(calls(parse(source)))).toEqual([
      { callee: "$a?->find", line: 2, column: 1, args: [{ name: "id", text: "1", constant: true, value: 1 }] },
      { callee: "parent::__construct", line: 3, column: 1, args: [{ text: "...$rest", constant: false }] },
      { callee: "class", line: 4, column: 1, args: [{ text: "1", constant: true, value: 1 }] },
      { callee: "Foo", line: 5, column: 1, args: [] },
      { callee: "\\md5", line: 6, column: 1, args: [{ text: "'x'", constant: true, value: "x" }] },
    ]);
  });

  it("walks a nested call after the call that holds it, filters by callee as written, and returns [] when none matches", () => {
    const source = "<?php\n$this->json($this->users->find($id));\n";
    expect(calls(parse(source)).map((call) => call.callee)).toEqual(["$this->json", "$this->users->find"]);
    expect(calls(parse(source), "$this->users->find")).toHaveLength(1);
    expect(calls(parse(source), "find")).toEqual([]);
    expect(calls(parse("<?php\nclass A {}\n"))).toEqual([]);
  });
});

describe("getUses (A-202)", () => {
  it("splits lists, drops a leading backslash, reads a group's kind and tells two namespaces apart", () => {
    const source = "<?php\nnamespace A;\nuse \\X\\One, Y\\Two as Second;\nuse function F\\{f, g};\nnamespace B;\nuse const C\\K;\n";
    expect(json(getUses(parse(source)))).toEqual([
      { name: "X\\One", kind: "class", namespace: "A", line: 3, column: 5 },
      { name: "Y\\Two", alias: "Second", kind: "class", namespace: "A", line: 3, column: 13 },
      { name: "F\\f", kind: "function", namespace: "A", line: 4, column: 17 },
      { name: "F\\g", kind: "function", namespace: "A", line: 4, column: 20 },
      { name: "C\\K", kind: "const", namespace: "B", line: 6, column: 11 },
    ]);
  });

  it("puts a use outside any namespace in namespace \"\", and ignores a trait use and a closure's use", () => {
    const source = "<?php\nuse X;\nclass A { use T; }\n$f = function () use ($x) {};\n";
    expect(json(getUses(parse(source)))).toEqual([{ name: "X", kind: "class", namespace: "", line: 2, column: 5 }]);
  });
});

describe("getTypes (A-203)", () => {
  it("does not list the & of a method that returns by reference as a modifier", () => {
    const source = "<?php\nclass A { function &m() {} public static function &n(): array {} }\n";
    expect(getTypes(parse(source))[0]!.members.map((member) => member.modifiers)).toEqual([[], ["public", "static"]]);
  });

  it("lists one entry per name of a multi-declaration and skips a type declared inside a condition", () => {
    const source = "<?php\nabstract class A\n{\n    use T1, \\Lib\\T2;\n    public const X = 1, Y = 2;\n    protected static ?int $a = null, $b;\n    abstract public function run(): void;\n}\nif (true) { class B {} }\n";
    expect(json(getTypes(parse(source)))).toEqual([
      {
        name: "A", namespace: "", kind: "class", modifiers: ["abstract"], attributes: [], extends: [], implements: [], traits: ["T1", "\\Lib\\T2"], line: 2, column: 16,
        members: [
          { name: "X", kind: "constant", modifiers: ["public"], attributes: [], line: 5, column: 18 },
          { name: "Y", kind: "constant", modifiers: ["public"], attributes: [], line: 5, column: 25 },
          { name: "a", kind: "property", type: "?int", modifiers: ["protected", "static"], attributes: [], line: 6, column: 27 },
          { name: "b", kind: "property", type: "?int", modifiers: ["protected", "static"], attributes: [], line: 6, column: 38 },
          { name: "run", kind: "method", type: "void", modifiers: ["abstract", "public"], attributes: [], line: 7, column: 30 },
        ],
      },
    ]);
  });

  it("is a query: the handle returns plain data and leaves the file as it is", async () => {
    const source = "<?php\nfinal readonly class A {}\n";
    let kinds: string[] = [];
    const outcome = await apply(source, async (h) => {
      kinds = (await h.getTypes()).map((type) => `${type.kind}:${type.modifiers.join(" ")}`);
    });
    expect(outcome.error).toBeUndefined();
    expect(kinds).toEqual(["class:final readonly"]);
    expect(outcome.modifies).toBe(0);
  });
});
