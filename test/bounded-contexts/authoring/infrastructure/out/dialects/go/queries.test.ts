import { describe, it, expect } from "bun:test";
import { parse } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/ast.ts";
import { calls, getAssignments, getCompositeLiterals, getDeclarations, getImports } from "../../../../../../../src/bounded-contexts/authoring/infrastructure/out/dialects/go/queries.ts";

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
      { callee: "Route", kind: "function", name: "Route", line: 7, column: 2, args: [{ kind: "string", text: 'prefix + "/users"', constant: true }] },
      { callee: "Route", kind: "function", name: "Route", line: 8, column: 2, args: [{ kind: "identifier", text: "admin", constant: true }] },
      { callee: "Route", kind: "function", name: "Route", line: 9, column: 2, args: [{ kind: "string", text: "`/raw`", constant: true, value: "/raw" }] },
      { callee: "Route", kind: "function", name: "Route", line: 10, column: 2, args: [{ kind: "number", text: "0x1F", constant: true, value: 31 }] },
      { callee: "Route", kind: "function", name: "Route", line: 11, column: 2, args: [{ kind: "identifier", text: "r.URL.Path", constant: false }] },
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
      { callee: "md5.New", kind: "method", name: "New", receiver: "md5", line: 6, column: 7, args: [] },
      { callee: "hash.Create", kind: "method", name: "Create", receiver: "hash", line: 7, column: 2, args: [{ kind: "identifier", text: "alg", constant: true, value: "sha1" }] },
      { callee: "db.Query", kind: "method", name: "Query", receiver: "db", line: 8, column: 2, args: [{ kind: "concatenation", text: '"SELECT * FROM users WHERE id = " + id', constant: false }] },
      { callee: "[]byte", kind: "conversion", name: "[]byte", line: 9, column: 7, args: [{ kind: "identifier", text: "s", constant: false }] },
      { callee: "run", kind: "function", name: "run", line: 10, column: 2, args: [{ kind: "other", text: "args...", constant: false }] },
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
        { kind: "number", text: "0x1F", constant: true, value: 31 },
        { kind: "number", text: "0o17", constant: true, value: 15 },
        { kind: "number", text: "0b101", constant: true, value: 5 },
        { kind: "number", text: "017", constant: true, value: 15 },
        { kind: "number", text: "1_000", constant: true, value: 1000 },
        { kind: "number", text: "0", constant: true, value: 0 },
      ],
      [
        { kind: "number", text: "1.5e3", constant: true, value: 1500 },
        { kind: "number", text: ".5", constant: true, value: 0.5 },
        { kind: "number", text: "0x1p-2", constant: true, value: 0.25 },
        { kind: "number", text: "0x1.8p1", constant: true, value: 3 },
        { kind: "number", text: "1_0.5", constant: true, value: 10.5 },
      ],
      [
        { kind: "number", text: "'a'", constant: true },
        { kind: "number", text: "2i", constant: true },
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
      { kind: "identifier", text: "a", constant: true, value: 1 },
      { kind: "identifier", text: "b", constant: true, value: "two" },
      { kind: "identifier", text: "c", constant: false },
      { kind: "identifier", text: "d", constant: false },
      { kind: "identifier", text: "(a)", constant: true },
      { kind: "other", text: "(a + 1)", constant: true },
      { kind: "concatenation", text: "a + x", constant: false },
      { kind: "other", text: "-1", constant: false },
    ]);
  });

  it("does not loop on constants that name each other", () => {
    const source = go("const a = b", "const b = a", "func f() { g(a) }");
    expect(json(calls(source, "g")[0]!.args)).toEqual([{ kind: "identifier", text: "a", constant: false }]);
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

  it("reports every type of a grouped declaration, defined types and aliases included, and the types of a function", () => {
    const source = go("type (", "\tA struct{}", "\tID int", "\tAl = string", "\tI interface{}", ")", "", "func f() {", "\ttype Local struct{}", "}");
    expect(json(getDeclarations(source).map((d) => [d.kind, d.name, d.line, d.column]))).toEqual([
      ["struct", "A", 4, 2],
      ["type", "ID", 5, 2],
      ["alias", "Al", 6, 2],
      ["interface", "I", 7, 2],
      ["func", "f", 10, 6],
      ["struct", "Local", 11, 7],
    ]);
  });

  it("reads the type of a defined type and an alias without its type parameters (A-252)", () => {
    const source = go("type Set[T comparable] map[T]struct{}", "type Fn func(int) error", "type Names = []string");
    expect(json(getDeclarations(source))).toEqual([
      { kind: "type", name: "Set", type: "map[T]struct{}", line: 3, column: 6 },
      { kind: "type", name: "Fn", type: "func(int) error", line: 4, column: 6 },
      { kind: "alias", name: "Names", type: "[]string", line: 5, column: 6 },
    ]);
  });

  it("marks a type of a function with local and the function, and leaves function out of a function literal's (A-252)", () => {
    const source = go(
      "var run = func() {",
      "\ttype inLiteral int",
      "}",
      "",
      "func Open() {",
      "\tg := func() { type nested int }",
      "}",
      "",
      "func (s *Store[T]) Close() {",
      "\ttype tmp interface{ Done() }",
      "}"
    );
    expect(json(getDeclarations(source).filter((d) => d.kind !== "func" && d.kind !== "method"))).toEqual([
      { kind: "type", name: "inLiteral", type: "int", local: true, line: 4, column: 7 },
      { kind: "type", name: "nested", type: "int", local: true, function: "Open", line: 8, column: 21 },
      { kind: "interface", name: "tmp", methods: [{ name: "Done", parameters: [], results: [], line: 12, column: 22 }], embeds: [], local: true, function: "Store.Close", line: 12, column: 7 },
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

describe("calls: qualified, kind, name and receiver (A-247, A-248)", () => {
  const entries = (...lines: string[]) => json(calls(parse(lines.join("\n"))));

  it("resolves an import through its alias, its last element, its major-version suffix and a dot import", () => {
    const found = entries(
      "package p",
      "",
      "import (",
      '\t. "example.com/util"',
      '\t"gopkg.in/x/yaml/v3"',
      '\t"github.com/a/b/v2"',
      '\t_ "embed"',
      '\tosexec "os/exec"',
      ")",
      "",
      "func local() {}",
      "",
      "func main() {",
      '\tosexec.Command("ls")',
      "\tyaml.Marshal(x)",
      "\tb.Do()",
      "\tembed.Do()",
      "\tHelper()",
      "\tlocal()",
      "\tlen(x)",
      "\tpanic(x)",
      "\thttp.DefaultClient.Do(r)",
      "}"
    );
    expect(found.map((call) => call.qualified)).toEqual([
      "os/exec.Command",
      "gopkg.in/x/yaml/v3.Marshal",
      "github.com/a/b/v2.Do",
      undefined,
      "example.com/util.Helper",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(found.map((call) => call.kind)).toEqual(["function", "function", "function", "method", "function", "function", "function", "function", "method"]);
    expect(found.every((call) => !("qualified" in call) || call.qualified !== null)).toBe(true);
  });

  it("sets nothing for a bare callee when several dot imports could declare it, or the file declares it", () => {
    const found = entries("package p", "", 'import (\n\t. "a/b"\n\t. "c/d"\n)', "", "func main() {", "\tHelper()", "}");
    expect(found[0]).not.toHaveProperty("qualified");
    const declared = entries("package p", "", 'import . "a/b"', "", "type T int", "var V = 1", "func main() {", "\tT(1)", "\tV()", "}");
    expect(declared.every((call) => !("qualified" in call))).toBe(true);
  });

  it("reads a call of the generic of a package and its type arguments", () => {
    const found = entries("package p", "", 'import "slices"', "", "func main() {", "\tslices.Max[int](x)", "\tNew[int]()", "\ts.db.Query[T](q)", "}");
    expect(found).toEqual([
      { callee: "slices.Max[int]", kind: "function", name: "Max", qualified: "slices.Max", line: 6, column: 2, args: [{ kind: "identifier", text: "x", constant: false }] },
      { callee: "New[int]", kind: "function", name: "New", line: 7, column: 2, args: [] },
      { callee: "s.db.Query[T]", kind: "method", name: "Query", receiver: "s.db", line: 8, column: 2, args: [{ kind: "identifier", text: "q", constant: false }] },
    ]);
  });

  it("reports a conversion to a type literal as a conversion without receiver or qualified", () => {
    const found = entries("package p", "", "func main() {", "\t_ = (*T)(x)", "\t_ = struct{}(x)", "\t_ = interface{}(x)", "\t_ = (<-chan int)(c)", "\t_ = (func())(f)", "\t_ = [2]int(s)", "\t_ = (chan int)(c)", "}");
    expect(found.map((call) => [call.kind, call.name])).toEqual([
      ["conversion", "(*T)"],
      ["conversion", "struct{}"],
      ["conversion", "interface{}"],
      ["conversion", "(<-chan int)"],
      ["conversion", "(func())"],
      ["conversion", "[2]int"],
      ["conversion", "(chan int)"],
    ]);
    expect(found.some((call) => "receiver" in call || "qualified" in call)).toBe(false);
  });

  it("reads a conversion to a qualified or generic named type like a call", () => {
    const found = entries("package p", "", 'import "time"', "", "func main() {", "\t_ = time.Duration(n)", "\t_ = ID[int](n)", "}");
    expect(found.map((call) => [call.kind, call.name, call.qualified])).toEqual([
      ["function", "Duration", "time.Duration"],
      ["function", "ID", undefined],
    ]);
  });
});

describe("getAssignments (A-244, A-245)", () => {
  const entries = (...lines: string[]) => json(getAssignments(parse(lines.join("\n"))));

  it("returns variables, constants, fields and keys with the start of their target", () => {
    expect(
      entries(
        "package main",
        "",
        "var (",
        '\thost = "db"',
        "\tport = 5432",
        ")",
        "",
        "const retries = 3",
        "",
        "func main() {",
        '\tuser := "admin"',
        '\tuser = "root"',
        '\tcfg.Password = "x"',
        '\tm["token"] = "t"',
        '\tc := Config{Password: "secret", Debug: true}',
        '\th := map[string]string{"password": "x"}',
        "}"
      )
    ).toEqual([
      { kind: "variable", target: "host", name: "host", line: 4, column: 2, value: { kind: "string", text: '"db"', string: "db" } },
      { kind: "variable", target: "port", name: "port", line: 5, column: 2, value: { kind: "number", text: "5432" } },
      { kind: "constant", target: "retries", name: "retries", line: 8, column: 7, value: { kind: "number", text: "3" } },
      { kind: "variable", target: "user", name: "user", line: 11, column: 2, value: { kind: "string", text: '"admin"', string: "admin" } },
      { kind: "variable", target: "user", name: "user", line: 12, column: 2, value: { kind: "string", text: '"root"', string: "root" } },
      { kind: "field", target: "cfg.Password", name: "Password", line: 13, column: 2, value: { kind: "string", text: '"x"', string: "x" } },
      { kind: "key", target: 'm["token"]', name: "token", line: 14, column: 2, value: { kind: "string", text: '"t"', string: "t" } },
      { kind: "variable", target: "c", name: "c", line: 15, column: 2, value: { kind: "other", text: 'Config{Password: "secret", Debug: true}' } },
      { kind: "field", target: "Password", name: "Password", line: 15, column: 14, value: { kind: "string", text: '"secret"', string: "secret" } },
      { kind: "field", target: "Debug", name: "Debug", line: 15, column: 34, value: { kind: "boolean", text: "true" } },
      { kind: "variable", target: "h", name: "h", line: 16, column: 2, value: { kind: "other", text: 'map[string]string{"password": "x"}' } },
      { kind: "key", target: '"password"', name: "password", line: 16, column: 25, value: { kind: "string", text: '"x"', string: "x" } },
    ]);
  });

  it("gives one entry for each name, pairs values, and skips the forms that bind no value", () => {
    const found = entries(
      "package main",
      "",
      "const (",
      "\tA = iota",
      "\tB",
      ")",
      "",
      "func main() {",
      '\ta, b := 1, "x"',
      "\tc, d := f()",
      "\tvar e int",
      '\tvar g, h = "p", q',
      '\ts += "a"',
      "\ti++",
      "\t_ = 1",
      "\tfor i, v := range xs {",
      "\t}",
      "}"
    );
    expect(found.map((entry) => [entry.target, entry.value.kind])).toEqual([
      ["A", "identifier"],
      ["a", "number"],
      ["b", "string"],
      ["c", "call"],
      ["d", "call"],
      ["g", "string"],
      ["h", "identifier"],
    ]);
    expect(found.map((entry) => entry.column)).toEqual([2, 2, 5, 2, 5, 6, 9]);
  });

  it("reads the kind of each value from its syntax", () => {
    const found = entries(
      "package main",
      "",
      'const prefix = "/api"',
      "",
      "func main() {",
      "\ta := `raw`",
      "\tb := 1.5",
      "\tc := nil",
      '\td := fmt.Sprintf("%s", x)',
      '\te := "a" + x',
      '\tf := prefix + "/v1"',
      "\tg := y",
      '\th := []string{"a"}',
      "\ti := false",
      "\tj := cfg.Password",
      "\tk := 1 + 2",
      "\tl := 'r'",
      '\tm := ("a")',
      "\tn := []byte(s)",
      "\to := f().x",
      "\tp := func() {}",
      "\tq := a == b",
      "}"
    );
    expect(found.map((entry) => entry.value.kind)).toEqual([
      "string", "string", "number", "null", "call", "concatenation", "string", "identifier", "other", "boolean", "identifier", "other", "number", "string", "call", "other", "other", "other",
    ]);
    expect(found[6]!.value).toEqual({ kind: "string", text: 'prefix + "/v1"', string: "/api/v1" });
    expect(found[1]!.value).toEqual({ kind: "string", text: "`raw`", string: "raw" });
    expect(found[13]!.value).toEqual({ kind: "string", text: '("a")', string: "a" });
  });

  it("names a key by its string and a target by its last identifier, nested entries after their holder", () => {
    const found = entries(
      "package main",
      "",
      "func main() {",
      "\t*p = 1",
      "\ta[0] = 2",
      '\tm := map[string]T{"a": {X: 1}, 2: 3}',
      "}"
    );
    expect(found.map((entry) => [entry.kind, entry.name])).toEqual([
      ["variable", "p"],
      ["variable", "a"],
      ["variable", "m"],
      ["key", "a"],
      ["field", "X"],
      ["key", "2"],
    ]);
  });

  it("returns [] for a file that binds nothing", () => {
    expect(getAssignments(go("var x int"))).toEqual([]);
  });

  it("reads a keyed element that carries a comment", () => {
    const found = json(getAssignments(go("var c = Config{A: 1 /* one */, B: /* two */ 2, // three", "}")));
    expect(found.filter((e) => e.kind === "field").map((e) => [e.name, e.value.text])).toEqual([["A", "1"], ["B", "2"]]);
  });
});

describe("calls argument kind (A-249)", () => {
  it("gives a spread argument the kind other, keeping its `...`", () => {
    const source = go("func f() {", "\trun(xs...)", '\trun([]string{"a"}...)', "\trun(x, ys...)", "}");
    expect(json(calls(source, "run").map((c) => c.args.map((a) => [a.kind, a.text])))).toEqual([
      [["other", "xs..."]],
      [["other", '[]string{"a"}...']],
      [["identifier", "x"], ["other", "ys..."]],
    ]);
  });

  it("does not change constant or value when it reads the kind", () => {
    const source = go('const prefix = "/api"', "func f() {", '\trun(prefix + "/v1", prefix, (x), nil, true, f(), 1.5)', "}");
    expect(json(calls(source, "run")[0]!.args)).toEqual([
      { kind: "string", text: 'prefix + "/v1"', constant: true },
      { kind: "identifier", text: "prefix", constant: true, value: "/api" },
      { kind: "identifier", text: "(x)", constant: false },
      { kind: "null", text: "nil", constant: false },
      { kind: "boolean", text: "true", constant: false },
      { kind: "call", text: "f()", constant: false },
      { kind: "number", text: "1.5", constant: true, value: 1.5 },
    ]);
  });

  it("reads the same kind as getAssignments gives the same text", () => {
    const source = go('const a = "x"', "var v = a + y", "func f() { g(a + y) }");
    expect(calls(source, "g")[0]!.args[0]!.kind).toBe(getAssignments(source).find((e) => e.name === "v")!.value.kind);
  });
});

describe("getCompositeLiterals (A-251)", () => {
  it("returns the type, the qualified type, the keyed fields and the positional count of each literal", () => {
    const source = parse(
      [
        "package main",
        "",
        "import (",
        '\t"net/http"',
        '\tt "time"',
        ")",
        "",
        "func main() {",
        "\ta := &http.Client{}",
        "\tb := http.Client{Timeout: 5 * t.Second}",
        '\tc := map[string]int{"a": 1}',
        '\td := []string{"x", "y"}',
        "\te := struct{ A int }{A: 1}",
        "}",
        "",
      ].join("\n")
    );
    expect(json(getCompositeLiterals(source))).toEqual([
      { type: "http.Client", qualified: "net/http.Client", fields: [], positional: 0, line: 9, column: 8 },
      {
        type: "http.Client",
        qualified: "net/http.Client",
        positional: 0,
        line: 10,
        column: 7,
        fields: [{ kind: "field", name: "Timeout", line: 10, column: 19, value: { kind: "other", text: "5 * t.Second", constant: false } }],
      },
      {
        type: "map[string]int",
        positional: 0,
        line: 11,
        column: 7,
        fields: [{ kind: "key", name: "a", line: 11, column: 22, value: { kind: "number", text: "1", constant: true, value: 1 } }],
      },
      { type: "[]string", fields: [], positional: 2, line: 12, column: 7 },
      {
        type: "struct{ A int }",
        positional: 0,
        line: 13,
        column: 7,
        fields: [{ kind: "field", name: "A", line: 13, column: 23, value: { kind: "number", text: "1", constant: true, value: 1 } }],
      },
    ]);
  });

  it("gives an elided literal the element or key type, and no type when the type around it is a name", () => {
    const source = go(
      'import "net/http"',
      "",
      "type Users []T",
      "",
      "func f() {",
      "\ta := [][]*T{{{A: 1}}}",
      "\tb := map[T]http.Client{{A: 1}: {}}",
      "\tc := Users{{A: 1}}",
      "}"
    );
    expect(getCompositeLiterals(source).map((l) => `${l.type ?? "-"} ${l.qualified ?? "-"} ${l.line}:${l.column}`)).toEqual([
      "[][]*T - 8:7",
      "[]*T - 8:14",
      "T - 8:15",
      "map[T]http.Client - 9:7",
      "T - 9:25",
      "http.Client net/http.Client 9:33",
      "Users - 10:7",
      "- - 10:13",
    ]);
  });

  it("lists a literal before the ones inside it, and keeps a nested literal as the value of its field", () => {
    const source = go("var x = Outer{In: Inner{N: 1}, f: func() { _ = Deep{} }}");
    const found = json(getCompositeLiterals(source));
    expect(found.map((l) => l.type)).toEqual(["Outer", "Inner", "Deep"]);
    expect(found[0]!.fields[0]!.value).toEqual({ kind: "other", text: "Inner{N: 1}", constant: false });
  });

  it("counts positional elements next to keyed ones and takes a string or an expression key as key", () => {
    const source = go('var x = map[string]int{"a b": 1, k: 2, 3 + 4: 5}', "var y = T{1, 2}");
    const [map, positional] = json(getCompositeLiterals(source));
    expect(map!.fields.map((f) => [f.kind, f.name])).toEqual([["key", "a b"], ["field", "k"], ["key", "3 + 4"]]);
    expect(positional).toMatchObject({ type: "T", positional: 2, fields: [] });
  });

  it("resolves a bare type through a single dot import, as a callee", () => {
    const source = go('import . "net/http"', "var c = Client{}", "type Client2 struct{}", "var d = Client2{}");
    expect(getCompositeLiterals(source).map((l) => l.qualified ?? "-")).toEqual(["net/http.Client", "-"]);
  });
});
