import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/ast.ts";
import { calls, getDeclarations, getImports } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/queries.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const go = (...lines: string[]): ReturnType<typeof parse> => parse(["package p", "", ...lines, ""].join("\n"));

describe("A-205 parse", () => {
  it("rejects syntax errors and a file without a package clause", () => {
    expect(() => parse("package a\n\nfunc f() {")).toThrow("invalid Go");
    expect(() => parse("func f() {}\n")).toThrow("invalid Go");
    expect(() => parse("// c\n")).toThrow("invalid Go");
  });

  it("accepts code that does not compile", () => {
    expect(() => parse('package a\n\nimport "unused"\n\nvar x Unknown\n')).not.toThrow();
  });
});

describe("calls (A-212, A-213)", () => {
  it("reports a value built only from constants as constant, and one that reads a field as not", () => {
    const source = parse(
      [
        "package routes",
        "",
        'const prefix = "/api"',
        "",
        "func Register() {",
        '\tconst admin = prefix + "/admin"',
        '\tRoute(prefix + "/users")',
        "\tRoute(admin)",
        "\tRoute(`/raw`)",
        "\tRoute(0x1F)",
        "\tRoute(r.URL.Path)",
        "}",
        "",
      ].join("\n")
    );
    expect(json(calls(source, "Route"))).toEqual([
      { callee: "Route", line: 7, column: 2, args: [{ text: 'prefix + "/users"', constant: true }] },
      { callee: "Route", line: 8, column: 2, args: [{ text: "admin", constant: true }] },
      { callee: "Route", line: 9, column: 2, args: [{ text: "`/raw`", constant: true, value: "/raw" }] },
      { callee: "Route", line: 10, column: 2, args: [{ text: "0x1F", constant: true, value: 31 }] },
      { callee: "Route", line: 11, column: 2, args: [{ text: "r.URL.Path", constant: false }] },
    ]);
  });

  it("returns every call and conversion with its arguments", () => {
    const source = parse(
      [
        "package main",
        "",
        'const alg = "sha1"',
        "",
        "func main() {",
        "\th := md5.New()",
        "\thash.Create(alg)",
        '\tdb.Query("SELECT * FROM users WHERE id = " + id)',
        "\tb := []byte(s)",
        "\trun(args...)",
        "}",
        "",
      ].join("\n")
    );
    expect(json(calls(source))).toEqual([
      { callee: "md5.New", line: 6, column: 7, args: [] },
      { callee: "hash.Create", line: 7, column: 2, args: [{ text: "alg", constant: true, value: "sha1" }] },
      { callee: "db.Query", line: 8, column: 2, args: [{ text: '"SELECT * FROM users WHERE id = " + id', constant: false }] },
      { callee: "[]byte", line: 9, column: 7, args: [{ text: "s", constant: false }] },
      { callee: "run", line: 10, column: 2, args: [{ text: "args...", constant: false }] },
    ]);
  });

  it("reports a generic call and a generic conversion with their type arguments in the callee", () => {
    const source = go("func f() {", "\tNew[int]()", "\tMap[int, string](x)", "}");
    expect(calls(source).map((call) => call.callee)).toEqual(["New[int]", "Map[int, string]"]);
    expect(calls(source, "New[int]")).toHaveLength(1);
  });

  it("filters by the callee as written and returns [] when none matches", () => {
    const source = go("func f() {", "\tmd5.New()", "\tsha1.New()", "}");
    expect(calls(source, "md5.New")).toHaveLength(1);
    expect(calls(source, "Nope")).toEqual([]);
    expect(calls(go("var x = 1"))).toEqual([]);
  });

  it("lists a nested call after the call that holds it", () => {
    const source = go("func f() {", "\ta(b(c))", "}");
    expect(calls(source).map((call) => call.callee)).toEqual(["a", "b"]);
  });

  it("decodes interpreted string escapes and keeps raw strings without carriage returns", () => {
    const source = parse('package p\n\nfunc f() {\n\tg("a\\n\\t\\"\\\\\\x41\\101\\u00e9\\U0001F600\\a\\b\\f\\r\\v\\\'")\n\tg(`x\r\ny`)\n}\n'.replace("\\'", "'"));
    expect(calls(source).map((call) => call.args[0]!.value)).toEqual(['a\n\t"\\AA\u00e9\u{1F600}\x07\b\f\r\v\'', "x\ny"]);
  });

  it("reads integers in every base and floats, and leaves rune and imaginary literals without a value", () => {
    const source = go("func f() {", "\tg(0x1F, 0o17, 0b101, 017, 1_000, 0)", "\tg(1.5e3, .5, 0x1p-2, 0x1.8p1, 1_0.5)", "\tg('a', 2i)", "}");
    expect(json(calls(source).map((call) => call.args))).toEqual([
      [
        { text: "0x1F", constant: true, value: 31 },
        { text: "0o17", constant: true, value: 15 },
        { text: "0b101", constant: true, value: 5 },
        { text: "017", constant: true, value: 15 },
        { text: "1_000", constant: true, value: 1000 },
        { text: "0", constant: true, value: 0 },
      ],
      [
        { text: "1.5e3", constant: true, value: 1500 },
        { text: ".5", constant: true, value: 0.5 },
        { text: "0x1p-2", constant: true, value: 0.25 },
        { text: "0x1.8p1", constant: true, value: 3 },
        { text: "1_0.5", constant: true, value: 10.5 },
      ],
      [
        { text: "'a'", constant: true },
        { text: "2i", constant: true },
      ],
    ]);
  });

  it("resolves a const by name, the n-th name to the n-th value, and nothing after iota", () => {
    const source = go(
      "const (",
      "\ta, b = 1, \"two\"",
      "\tc = iota",
      "\td",
      ")",
      "",
      "func f() {",
      "\tg(a, b, c, d, (a), (a + 1), a + x, -1)",
      "}"
    );
    expect(json(calls(source, "g")[0]!.args)).toEqual([
      { text: "a", constant: true, value: 1 },
      { text: "b", constant: true, value: "two" },
      { text: "c", constant: false },
      { text: "d", constant: false },
      { text: "(a)", constant: true },
      { text: "(a + 1)", constant: true },
      { text: "a + x", constant: false },
      { text: "-1", constant: false },
    ]);
  });

  it("does not loop on constants that name each other", () => {
    const source = go("const a = b", "const b = a", "func f() { g(a) }");
    expect(json(calls(source, "g")[0]!.args)).toEqual([{ text: "a", constant: false }]);
  });

  it("counts a tab as one column", () => {
    expect(calls(go("func f() {", "\t\tg()", "}"))[0]).toMatchObject({ line: 4, column: 3 });
  });
});

describe("getImports (A-214)", () => {
  it("returns single, grouped, aliased, blank and dot imports", () => {
    const source = parse(
      ['package main', "", 'import "fmt"', "", "import (", '\t"os"', '\tstr "strings"', "", '\t_ "embed"', '\t. "math"', ")", ""].join("\n")
    );
    expect(json(getImports(source))).toEqual([
      { path: "fmt", line: 3, column: 8 },
      { path: "os", line: 6, column: 2 },
      { path: "strings", name: "str", line: 7, column: 2 },
      { path: "embed", name: "_", line: 9, column: 2 },
      { path: "math", name: ".", line: 10, column: 2 },
    ]);
  });

  it("unquotes a raw string path and returns [] for a file without imports", () => {
    expect(json(getImports(go("import `net/http`")))).toEqual([{ path: "net/http", line: 3, column: 8 }]);
    expect(getImports(go("var x = 1"))).toEqual([]);
  });
});

describe("getDeclarations (A-215)", () => {
  it("returns structs with tags, interfaces, functions and methods with their receiver", () => {
    const source = parse(
      [
        "package store",
        "",
        "type User struct {",
        "\tID   int    `json:\"id\"`",
        "\tName string `json:\"name\" db:\"name\"`",
        "\t*Base",
        "}",
        "",
        "type Store interface {",
        "\tGet(ctx context.Context, id int) (*User, error)",
        "\tio.Closer",
        "}",
        "",
        "func New(db *sql.DB) *Store {",
        "\treturn nil",
        "}",
        "",
        "func (s *store) Get(ctx context.Context, id int) (*User, error) {",
        "\treturn nil, nil",
        "}",
        "",
      ].join("\n")
    );
    expect(json(getDeclarations(source))).toEqual([
      {
        kind: "struct", name: "User", line: 3, column: 6,
        fields: [
          { name: "ID", type: "int", tag: 'json:"id"', embedded: false, line: 4, column: 2 },
          { name: "Name", type: "string", tag: 'json:"name" db:"name"', embedded: false, line: 5, column: 2 },
          { name: "Base", type: "*Base", embedded: true, line: 6, column: 2 },
        ],
      },
      {
        kind: "interface", name: "Store", line: 9, column: 6, embeds: ["io.Closer"],
        methods: [
          {
            name: "Get", line: 10, column: 2,
            parameters: [{ name: "ctx", type: "context.Context" }, { name: "id", type: "int" }],
            results: [{ type: "*User" }, { type: "error" }],
          },
        ],
      },
      { kind: "func", name: "New", line: 14, column: 6, parameters: [{ name: "db", type: "*sql.DB" }], results: [{ type: "*Store" }] },
      {
        kind: "method", name: "Get", line: 18, column: 17,
        receiver: { name: "s", type: "store", pointer: true },
        parameters: [{ name: "ctx", type: "context.Context" }, { name: "id", type: "int" }],
        results: [{ type: "*User" }, { type: "error" }],
      },
    ]);
  });

  it("reports types of a grouped declaration and skips other types, aliases and nested declarations", () => {
    const source = go("type (", "\tA struct{}", "\tID int", "\tAl = string", "\tI interface{}", ")", "", "func f() {", "\ttype Local struct{}", "}");
    expect(json(getDeclarations(source).map((d) => [d.kind, d.name, d.line, d.column]))).toEqual([
      ["struct", "A", 4, 2],
      ["interface", "I", 7, 2],
      ["func", "f", 10, 6],
    ]);
  });

  it("gives an entry per name for `a, b int` in fields and parameters, and decodes an interpreted tag", () => {
    const source = go('type T struct {', '\tA, B int "x:\\"1\\""', "}", "", "func f(a, b int, c ...string) (x, y int) {}");
    const [struct, func] = json(getDeclarations(source)) as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(struct!.fields).toEqual([
      { name: "A", type: "int", tag: 'x:"1"', embedded: false, line: 4, column: 2 },
      { name: "B", type: "int", tag: 'x:"1"', embedded: false, line: 4, column: 5 },
    ]);
    expect(func).toMatchObject({
      parameters: [{ name: "a", type: "int" }, { name: "b", type: "int" }, { name: "c", type: "...string" }],
      results: [{ name: "x", type: "int" }, { name: "y", type: "int" }],
    });
  });

  it("names an embedded field by its type name without `*`, package and type arguments", () => {
    const source = go("type T struct {", "\tio.Reader", "\t*pkg.Base[int]", "\tList[string] `a:\"b\"`", "}");
    expect(json(getDeclarations(source)[0]!)).toMatchObject({
      fields: [
        { name: "Reader", type: "io.Reader", embedded: true, line: 4, column: 2 },
        { name: "Base", type: "*pkg.Base[int]", embedded: true, line: 5, column: 2 },
        { name: "List", type: "List[string]", tag: 'a:"b"', embedded: true, line: 6, column: 2 },
      ],
    });
  });

  it("reports an unnamed receiver and a generic receiver without type parameters", () => {
    const source = go("func (T) A() {}", "func (l *List[T]) B(x T) int { return 0 }", "func (l List[K, V]) C() {}");
    expect(json(getDeclarations(source))).toEqual([
      { kind: "method", name: "A", line: 3, column: 10, receiver: { type: "T", pointer: false }, parameters: [], results: [] },
      {
        kind: "method", name: "B", line: 4, column: 19,
        receiver: { name: "l", type: "List", pointer: true }, parameters: [{ name: "x", type: "T" }], results: [{ type: "int" }],
      },
      { kind: "method", name: "C", line: 5, column: 21, receiver: { name: "l", type: "List", pointer: false }, parameters: [], results: [] },
    ]);
  });

  it("reports interface embeds, constraints and methods in order, and unnamed parameters", () => {
    const source = go("type C interface {", "\t~int | string", "\tfmt.Stringer", "\tM(int, ...string)", "}");
    expect(json(getDeclarations(source)[0]!)).toEqual({
      kind: "interface", name: "C", line: 3, column: 6,
      embeds: ["~int | string", "fmt.Stringer"],
      methods: [{ name: "M", line: 6, column: 2, parameters: [{ type: "int" }, { type: "...string" }], results: [] }],
    });
  });

  it("returns [] when the file declares none", () => {
    expect(getDeclarations(go("var x = 1"))).toEqual([]);
  });
});
