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

  it("resolves a bare name, self::NAME and C::NAME to a const of the file, the first declaration winning, and parent::NAME only through an extends", () => {
    const source = "<?php\nconst A = 'one';\nconst A = 'two';\nclass C { const B = 2; function m() { f(A, self::B, static::B, parent::B, C::B); } }\n";
    expect(argsOf(source)[0]).toEqual([
      { text: "A", constant: true, value: "one", kind: "identifier" },
      { text: "self::B", constant: true, value: 2, kind: "other" },
      { text: "static::B", constant: true, value: 2, kind: "other" },
      { text: "parent::B", constant: false, kind: "other" },
      { text: "C::B", constant: true, value: 2, kind: "other" },
    ]);
  });

  it("self::NAME resolves in the type that holds it, and a bare name never reads a class constant", () => {
    const source = "<?php\nclass A { const X = 'a'; }\nclass B { const X = 'b'; function f() { g(self::X, X); } }\n";
    expect(argsOf(source)[0]).toEqual([
      { text: "self::X", constant: true, value: "b", kind: "other" },
      { text: "X", constant: false, kind: "identifier" },
    ]);
  });

  it("keeps an escape it cannot decode as written, and never throws on one", () => {
    const source = '<?php\nf("\\u{110000}", "\\x", "\\xZ");\n';
    expect(argsOf(source)[0]!.map((arg) => arg.value)).toEqual(["\\u{110000}", "\\x", "\\xZ"]);
  });

  it("a concatenation of constants is constant; an interpolation, a cycle or a call is not, and a plain heredoc is", () => {
    const source = "<?php\nconst X = Y;\nconst Y = X;\nf(('a' . 'b') . 'c', \"a{$b}\", <<<EOT\nhi\nEOT, X, g());\n";
    expect(argsOf(source)[0]!.map((arg) => arg.constant)).toEqual([true, false, true, false, false]);
  });
});

describe("calls (A-201)", () => {
  it("returns nullsafe, static and anonymous-class calls, with named and spread arguments", () => {
    const source = "<?php\n$a?->find(id: 1);\nparent::__construct(...$rest);\nnew class(1) {};\nnew Foo;\n\\md5('x');\n";
    expect(json(calls(parse(source)))).toEqual([
      { callee: "$a?->find", kind: "method", name: "find", receiver: "$a", line: 2, column: 1, args: [{ name: "id", text: "1", constant: true, value: 1, kind: "number" }] },
      { callee: "parent::__construct", kind: "static", name: "__construct", receiver: "parent", line: 3, column: 1, args: [{ text: "...$rest", constant: false, kind: "other" }] },
      { callee: "class", kind: "new", name: "class", line: 4, column: 1, args: [{ text: "1", constant: true, value: 1, kind: "number" }] },
      { callee: "Foo", kind: "new", name: "Foo", line: 5, column: 1, args: [] },
      { callee: "\\md5", kind: "function", name: "md5", qualified: "md5", line: 6, column: 1, args: [{ text: "'x'", constant: true, value: "x", kind: "string" }] },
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

describe("calls argument kinds (A-235)", () => {
  const kinds = (args: string) => calls(parse(`<?php\nconst P = 'p';\nf(${args});\n`), "f")[0]!.args.map((arg) => arg.kind);

  it("classifies each argument by its syntax, with the value kinds of A-231", () => {
    expect(kinds(`'a', "b", "x{$y}", 1, -2.5, true, NULL, $v, P, \\App\\V, g(), new Foo, 'a' . $b, 'a' . 'b', [1], self::K, 1 + 2`)).toEqual([
      "string", "string", "interpolated", "number", "number", "boolean", "null", "identifier", "identifier", "identifier", "call", "call", "concatenation", "string", "other", "other", "other",
    ]);
  });

  it("gives a named argument the kind of its value and a spread the kind other", () => {
    expect(kinds(`mode: 'x', flag: false, ...$rest, ...['a']`)).toEqual(["string", "boolean", "other", "other"]);
  });

  it("keeps kind independent of constant and value", () => {
    const [named, folded, name] = calls(parse("<?php\nconst P = 'p';\nf(P, 'a' . 'b', $x);\n"))[0]!.args;
    expect(named).toEqual({ text: "P", constant: true, value: "p", kind: "identifier" });
    expect(folded).toEqual({ text: "'a' . 'b'", constant: true, kind: "string" });
    expect(name).toEqual({ text: "$x", constant: false, kind: "identifier" });
  });
});

describe("calls kind, name and receiver (A-233)", () => {
  const entries = (source: string) => json(calls(parse(source))).map(({ callee, kind, name, receiver }) => ({ callee, kind, name, ...(receiver !== undefined && { receiver }) }));

  it("ignores the spaces and comments around -> and ::, and keeps them in callee", () => {
    expect(entries("<?php\n$db -> query(1);\n$db /* c */ -> fetch(1);\nDB :: raw(1);\n")).toEqual([
      { callee: "$db -> query", kind: "method", name: "query", receiver: "$db" },
      { callee: "$db /* c */ -> fetch", kind: "method", name: "fetch", receiver: "$db" },
      { callee: "DB :: raw", kind: "static", name: "raw", receiver: "DB" },
    ]);
  });

  it("names the class of a new by its last segment, without a leading backslash", () => {
    expect(entries("<?php\nnew \\App\\Mailer;\nnew Mailer();\nnew class {};\n")).toEqual([
      { callee: "\\App\\Mailer", kind: "new", name: "Mailer" },
      { callee: "Mailer", kind: "new", name: "Mailer" },
      { callee: "class", kind: "new", name: "class" },
    ]);
  });

  it("gives the text of a dynamic function, member or class", () => {
    expect(entries("<?php\n$f();\n$db->$m();\n$x::make();\nDB::$s();\nnew $cls();\nnew static;\n($g)();\n")).toEqual([
      { callee: "$f", kind: "function", name: "$f" },
      { callee: "$db->$m", kind: "method", name: "$m", receiver: "$db" },
      { callee: "$x::make", kind: "static", name: "make", receiver: "$x" },
      { callee: "DB::$s", kind: "static", name: "$s", receiver: "DB" },
      { callee: "$cls", kind: "new", name: "$cls" },
      { callee: "static", kind: "new", name: "static" },
      { callee: "($g)", kind: "function", name: "($g)" },
    ]);
  });

  it("takes the last segment of a qualified function and the object of a chained call as the receiver", () => {
    expect(entries("<?php\n\\App\\route();\n$this->users->find($id);\n")).toEqual([
      { callee: "\\App\\route", kind: "function", name: "route" },
      { callee: "$this->users->find", kind: "method", name: "find", receiver: "$this->users" },
    ]);
  });

  it("is plain data: no field is null or undefined, and the order is callee, kind, name, receiver, qualified, line, column, args", () => {
    const [entry] = calls(parse("<?php\nnamespace A;\n\\App\\Cache::flush();\n"));
    expect(Object.keys(entry!)).toEqual(["callee", "kind", "name", "receiver", "qualified", "line", "column", "args"]);
    const [plain] = calls(parse("<?php\nmd5($a);\n"));
    expect(Object.keys(plain!)).toEqual(["callee", "kind", "name", "line", "column", "args"]);
  });

  it("is a query: the handle returns the entries and leaves the file as it is", async () => {
    let kinds: string[] = [];
    const outcome = await apply("<?php\n$a->b();\nC::d();\n", async (h) => {
      kinds = (await h.calls()).map((call) => `${call.kind}:${call.receiver}`);
    });
    expect(outcome.error).toBeUndefined();
    expect(kinds).toEqual(["method:$a", "static:C"]);
    expect(outcome.modifies).toBe(0);
  });
});

describe("calls qualified (A-234)", () => {
  const qualified = (source: string) => calls(parse(source)).map((call) => call.qualified);

  it("never qualifies a language construct written like a call, even when a use function names it", () => {
    const source = "<?php\nnamespace App;\nuse function Lib\\isset;\nuse function Lib\\eval;\nuse function Lib\\strlen;\nisset($a);\nempty($b);\neval($c);\nstrlen($d);\n";
    expect(qualified(source)).toEqual([undefined, undefined, undefined, "Lib\\strlen"]);
  });

  it("resolves a leading backslash as it is, in or out of a namespace", () => {
    expect(qualified("<?php\n\\md5($a);\n\\App\\run();\nnew \\App\\Mailer;\n")).toEqual(["md5", "App\\run", "App\\Mailer"]);
    expect(qualified("<?php\nnamespace A;\n\\md5($a);\n")).toEqual(["md5"]);
  });

  it("resolves an unqualified function only through use function, case-insensitively", () => {
    expect(qualified("<?php\nnamespace A;\nuse function B\\Route;\nroute(1);\nmd5(1);\n")).toEqual(["B\\Route", undefined]);
    expect(qualified("<?php\nuse function B\\route as go;\ngo(1);\nroute(1);\n")).toEqual(["B\\route", undefined]);
  });

  it("resolves a class and the first segment of a qualified name through a class use, an alias included", () => {
    const source = "<?php\nnamespace A;\nuse X\\DB;\nuse Y\\Crypto as C;\nnew DB;\nDB::raw();\nC\\hash();\nnew C\\Box();\n";
    expect(qualified(source)).toEqual(["X\\DB", "X\\DB::raw", "Y\\Crypto\\hash", "Y\\Crypto\\Box"]);
  });

  it("does not let a use function or a use const bind a class or a qualified name", () => {
    expect(qualified("<?php\nnamespace A;\nuse function B\\DB;\nuse const B\\C;\nnew DB;\nC\\f();\n")).toEqual(["A\\DB", "A\\C\\f"]);
  });

  it("resolves a class and a qualified function that no import binds to the current namespace", () => {
    expect(qualified("<?php\nnamespace App\\Http;\nnew Request;\nSub\\f();\nSub\\Cache::flush();\n")).toEqual(["App\\Http\\Request", "App\\Http\\Sub\\f", "App\\Http\\Sub\\Cache::flush"]);
  });

  it("settles nothing outside a namespace unless an import binds the head", () => {
    expect(qualified("<?php\nmd5(1);\nnew PDO;\nSub\\f();\nDB::raw();\n")).toEqual([undefined, undefined, undefined, undefined]);
    expect(qualified("<?php\nuse X\\DB;\nDB::raw();\n")).toEqual(["X\\DB::raw"]);
  });

  it("leaves self, static, parent, dynamic names, method calls and namespace-relative names without it", () => {
    const source = "<?php\nnamespace A;\nself::f();\nstatic::f();\nparent::f();\nnew self;\nnew static;\nnew parent;\n$f();\n$a->b();\nnew $c;\nDB::$m();\n$x::f();\nnamespace\\g();\nnew class {};\n";
    expect(qualified(source)).toEqual(Array(13).fill(undefined));
  });

  it("tells two namespaces and their imports apart, and ignores a use that comes after the call", () => {
    const source = "<?php\nnamespace A { use X\\DB; DB::raw(); }\nnamespace B { DB::raw(); }\nnamespace C { DB::raw(); use X\\DB; }\n";
    expect(qualified(source)).toEqual(["X\\DB::raw", "B\\DB::raw", "C\\DB::raw"]);
  });

  it("filters by callee as written before it resolves", () => {
    const source = "<?php\nnamespace A;\nuse X\\DB;\nDB::raw();\n\\Y\\DB::raw();\n";
    expect(calls(parse(source), "DB::raw").map((call) => call.qualified)).toEqual(["X\\DB::raw"]);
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
