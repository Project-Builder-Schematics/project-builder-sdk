import { describe, it, expect } from "bun:test";
import { apply, expectFile, expectReject } from "./harness.ts";

describe("argument checks (A-206)", () => {
  const source = 'package a\n\nimport "fmt"\n\ntype User struct {\n\tID int\n}\n';

  it.each([
    ["an import path with a quote", (h: any) => h.addImport('fmt" "os'), '`path` "fmt\\" \\"os" is '],
    ["an empty import path", (h: any) => h.addImport(""), '`path` "" is '],
    ["a path with a space", (h: any) => h.addImport("a b"), "`path` "],
    ["a path with a control character", (h: any) => h.addImport("a\u0001b"), "`path` "],
    ["a path with a forbidden character", (h: any) => h.addImport("a*b"), "`path` "],
    ["a path that is not a string", (h: any) => h.addImport(1), "`path` must be a string"],
    ["an import name that is not an identifier", (h: any) => h.addImport("fmt", { name: "1x" }), "`options` must "],
    ["an import name that is a keyword", (h: any) => h.addImport("fmt", { name: "func" }), "`options` must "],
    ["an unknown option", (h: any) => h.addImport("fmt", { alias: "f" }), "`options` must hold only"],
    ["a keyword field name", (h: any) => h.addStructField("User", "type", "int"), '`name` "type" is '],
    ["the blank field name", (h: any) => h.addStructField("User", "_", "int"), '`name` "_" is '],
    ["a type that is two types", (h: any) => h.addStructField("User", "A", "int, string"), "`type` "],
    ["a type with a stray bracket", (h: any) => h.addStructField("User", "ID", "int)"), '`type` "int)" is '],
    ["a type with a value", (h: any) => h.addStructField("User", "A", "int = 1"), "`type` "],
    ["a type with a comment", (h: any) => h.addStructField("User", "A", "int /* x */"), "`type` "],
    ["a tag with a backquote", (h: any) => h.addStructField("User", "ID", "int", { tag: "a`b" }), "`options` must "],
    ["a tag with a raw line break", (h: any) => h.addStructField("User", "A", "int", { tag: "a\nb" }), "`options` must "],
    ["a typeName that is a keyword", (h: any) => h.addStructField("var", "A", "int"), '`typeName` "var" is '],
    ["a function source that is not a string", (h: any) => h.addFunction(1), "`source` must be a string"],
    ["a function source with two functions", (h: any) => h.addFunction("func C() {}\nfunc D() {}"), "`source` must be exactly one"],
    ["a function source with its brace on the next line", (h: any) => h.addFunction("func C()\n{\n}"), "`source` must be exactly one"],
    ["a function source with a multi-line call missing its comma", (h: any) => h.addFunction("func C() {\n\tg(1,\n\t\t2\n\t)\n}"), "`source` must be exactly one"],
    ["a method source with its brace on the next line", (h: any) => h.addMethod("User", "func (u User) C()\n{\n}"), "`source` must be exactly one"],
    ["a type broken where Go inserts a semicolon", (h: any) => h.addStructField("User", "A", "map[string]\nint"), "`type` "],
    ["a multi-line func type with its brace-free list missing its comma", (h: any) => h.addStructField("User", "A", "func(\n\ta int\n)"), "`type` "],
    ["an import name that is not a string", (h: any) => h.addImport("fmt", { name: 1 }), "`options` must hold a `name` that is a string"],
    ["a tag that is not a string", (h: any) => h.addStructField("User", "A", "int", { tag: 1 }), "`options` must hold a `tag` that is a string"],
    ["a function source with a receiver", (h: any) => h.addFunction("func (s *S) C() {}"), "`source` must be exactly one"],
    ["a function source that is a variable", (h: any) => h.addFunction("var x = 1"), "`source` must be exactly one"],
    ["a method source without a receiver", (h: any) => h.addMethod("User", "func Run() {}"), "`source` must be exactly one"],
    ["a method source of another type", (h: any) => h.addMethod("User", "func (t *T) Stop() {}"), "`source` must be exactly one"],
  ])("rejects %s, naming the argument, and leaves the file as it is", async (_, chain, fragment) => {
    await expectReject(source, chain, fragment);
  });

  it("rejects an invalid value even where the op would leave the file as it is", async () => {
    await expectReject(source, (h: any) => h.addImport("fmt", { name: "func" }), "`options`");
    await expectReject(source, (h: any) => h.addStructField("User", "ID", "int)"), "`type`");
  });

  it("names the op in every rejection", async () => {
    const outcome = await apply(source, (h: any) => h.addStructField("Missing", "A", "int"));
    expect(outcome.error!.message).toContain("addStructField");
  });

  it("accepts a Unicode name and a generic type", async () => {
    await expectFile(
      'package a\n\ntype T struct {\n\tID int\n}\n',
      (h) => h.addStructField("T", "名前", "map[string][]*pkg.Item"),
      "package a\n\ntype T struct {\n\tID int\n\t名前 map[string][]*pkg.Item\n}\n"
    );
  });
});

describe("addImport (A-208)", () => {
  it("puts an import in the first group of its kind, sorted", async () => {
    await expectFile(
      'package main\n\nimport (\n\t"fmt"\n\t"os"\n\n\t"github.com/acme/log"\n)\n',
      (h) => h.addImport("context").addImport("github.com/acme/db"),
      'package main\n\nimport (\n\t"context"\n\t"fmt"\n\t"os"\n\n\t"github.com/acme/db"\n\t"github.com/acme/log"\n)\n'
    );
  });

  it("sorts by path and goes after the last import when none sorts later", async () => {
    await expectFile('package a\n\nimport (\n\t"fmt"\n)\n', (h) => h.addImport("zlib").addImport("io"), 'package a\n\nimport (\n\t"fmt"\n\t"io"\n\t"zlib"\n)\n');
  });

  it("starts a new group for a kind no group holds: standard before the first, other after the last", async () => {
    await expectFile(
      'package main\n\nimport (\n\t"fmt"\n\t"os"\n)\n',
      (h) => h.addImport("github.com/acme/db", { name: "store" }),
      'package main\n\nimport (\n\t"fmt"\n\t"os"\n\n\tstore "github.com/acme/db"\n)\n'
    );
    await expectFile(
      'package main\n\nimport (\n\t"github.com/acme/db"\n)\n',
      (h) => h.addImport("fmt"),
      'package main\n\nimport (\n\t"fmt"\n\n\t"github.com/acme/db"\n)\n'
    );
  });

  it("turns a single declaration into one with parentheses", async () => {
    await expectFile('package main\n\nimport "os"\n', (h) => h.addImport("fmt"), 'package main\n\nimport (\n\t"fmt"\n\t"os"\n)\n');
    await expectFile(
      'package main\n\nimport "os" // the os\n',
      (h) => h.addImport("fmt"),
      'package main\n\nimport (\n\t"fmt"\n\t"os" // the os\n)\n'
    );
  });

  it("extends the first parenthesized declaration, not a single one before it", async () => {
    await expectFile(
      'package a\n\nimport "C"\nimport (\n\t"os"\n)\n',
      (h) => h.addImport("fmt"),
      'package a\n\nimport "C"\nimport (\n\t"fmt"\n\t"os"\n)\n'
    );
  });

  it("writes a declaration after the package clause, or after the last declaration, and never touches import \"C\"", async () => {
    await expectFile("package a\n\nfunc f() {}\n", (h) => h.addImport("fmt"), 'package a\n\nimport "fmt"\n\nfunc f() {}\n');
    await expectFile("package a\n", (h) => h.addImport("fmt"), 'package a\n\nimport "fmt"\n');
    await expectFile("package a", (h) => h.addImport("fmt"), 'package a\n\nimport "fmt"');
    await expectFile("package a\nfunc f() {}\n", (h) => h.addImport("fmt"), 'package a\n\nimport "fmt"\n\nfunc f() {}\n');
    await expectFile(
      'package a\n\n// #include <stdio.h>\nimport "C"\n\nfunc f() {}\n',
      (h) => h.addImport("fmt"),
      'package a\n\n// #include <stdio.h>\nimport "C"\n\nimport "fmt"\n\nfunc f() {}\n'
    );
  });

  it("converts the first single declaration other than import \"C\" when the file has both", async () => {
    await expectFile(
      'package a\n\nimport "C"\n\nimport "os"\n',
      (h) => h.addImport("fmt"),
      'package a\n\nimport "C"\n\nimport (\n\t"fmt"\n\t"os"\n)\n'
    );
  });

  it("changes nothing for an import already there, under the same name or none", async () => {
    await expectFile('package a\n\nimport "fmt"\n', (h) => h.addImport("fmt"), 'package a\n\nimport "fmt"\n');
    await expectFile('package a\n\nimport _ "embed"\n', (h) => h.addImport("embed", { name: "_" }), 'package a\n\nimport _ "embed"\n');
    await expectFile('package a\n\nimport (\n\tio "io"\n)\n', (h) => h.addImport("io", { name: "io" }), 'package a\n\nimport (\n\tio "io"\n)\n');
  });

  it("rejects a path imported under another name and an alias given to another path", async () => {
    await expectReject('package a\n\nimport "fmt"\n', (h) => h.addImport("fmt", { name: "f" }), "addImport");
    await expectReject('package a\n\nimport f "fmt"\n', (h) => h.addImport("fmt"), "addImport");
    await expectReject('package a\n\nimport db "example.com/db"\n', (h) => h.addImport("example.com/store", { name: "db" }), "addImport");
  });

  it("adds a second blank import to a file that has one, since _ and . never clash", async () => {
    await expectFile(
      'package a\n\nimport (\n\t_ "github.com/lib/pq"\n)\n',
      (h) => h.addImport("embed", { name: "_" }).addImport("net/http/pprof", { name: "." }).addImport("github.com/x/y", { name: "." }),
      'package a\n\nimport (\n\t_ "embed"\n\t. "net/http/pprof"\n\n\t_ "github.com/lib/pq"\n\t. "github.com/x/y"\n)\n'
    );
  });

  it("keeps a comment above an import with it, and a trailing comment on its line", async () => {
    await expectFile(
      'package a\n\nimport (\n\t// fmt prints\n\t"fmt" // yes\n\t"os"\n)\n',
      (h) => h.addImport("net/http"),
      'package a\n\nimport (\n\t// fmt prints\n\t"fmt" // yes\n\t"net/http"\n\t"os"\n)\n'
    );
    await expectFile(
      'package a\n\nimport (\n\t"fmt"\n\t// os is the system\n\t"os"\n)\n',
      (h) => h.addImport("io"),
      'package a\n\nimport (\n\t"fmt"\n\t"io"\n\t// os is the system\n\t"os"\n)\n'
    );
  });

  it("fills an empty import declaration", async () => {
    await expectFile("package a\n\nimport ()\n", (h) => h.addImport("fmt"), 'package a\n\nimport (\n\t"fmt"\n)\n');
  });

  it("keeps CRLF line endings and the byte order mark", async () => {
    await expectFile(
      '﻿package a\r\n\r\nimport (\r\n\t"fmt"\r\n)\r\n',
      (h) => h.addImport("os").addImport("github.com/x/y"),
      '﻿package a\r\n\r\nimport (\r\n\t"fmt"\r\n\t"os"\r\n\r\n\t"github.com/x/y"\r\n)\r\n'
    );
    await expectFile("package a\r\n\r\nfunc f() {}\r\n", (h) => h.addImport("fmt"), 'package a\r\n\r\nimport "fmt"\r\n\r\nfunc f() {}\r\n');
  });

  it("fails the factory on a file that is not valid Go and leaves it as it is", async () => {
    for (const content of ["package a\n\nfunc f() {", "func f() {}"]) {
      const outcome = await apply(content, (h) => h.addImport("fmt"));
      expect(outcome.error?.message).toContain('could not parse "a.go"');
      expect(outcome.after).toBe(content);
    }
  });
});

describe("addStructField (A-207, A-209)", () => {
  it("realigns its section only", async () => {
    await expectFile(
      "package config\n\ntype Config struct {\n\tHost string\n\tPort int\n\n\tDebug bool\n}\n",
      (h) => h.addStructField("Config", "TimeoutSeconds", "int"),
      "package config\n\ntype Config struct {\n\tHost string\n\tPort int\n\n\tDebug          bool\n\tTimeoutSeconds int\n}\n"
    );
  });

  it("appends a tagged field and aligns names, types and tags", async () => {
    await expectFile(
      'package domain\n\ntype User struct {\n\tID   int    `json:"id"`\n\tName string `json:"name"`\n}\n',
      (h) => h.addStructField("User", "CreatedAt", "time.Time", { tag: 'json:"created_at"' }),
      'package domain\n\ntype User struct {\n\tID        int       `json:"id"`\n\tName      string    `json:"name"`\n\tCreatedAt time.Time `json:"created_at"`\n}\n'
    );
  });

  it("pads a type only among the lines that have a tag or a comment after it", async () => {
    await expectFile(
      'package a\n\ntype T struct {\n\tID   int `json:"id"`\n\tName string\n}\n',
      (h) => h.addStructField("T", "Age", "int", { tag: "a" }),
      'package a\n\ntype T struct {\n\tID   int `json:"id"`\n\tName string\n\tAge  int `a`\n}\n'
    );
  });

  it("aligns trailing comments as a column and leaves a lone comment unpadded", async () => {
    await expectFile(
      "package a\n\ntype T struct {\n\tA   int    // a\n\tBcd string // b\n}\n",
      (h) => h.addStructField("T", "Name", "bool"),
      "package a\n\ntype T struct {\n\tA    int    // a\n\tBcd  string // b\n\tName bool\n}\n"
    );
  });

  it("starts a new section after a blank line, a comment line or a multi-line field", async () => {
    await expectFile(
      "package a\n\ntype T struct {\n\tAaaaaa int\n\t// note\n\tB int\n}\n",
      (h) => h.addStructField("T", "Cc", "string"),
      "package a\n\ntype T struct {\n\tAaaaaa int\n\t// note\n\tB  int\n\tCc string\n}\n"
    );
    await expectFile(
      "package a\n\ntype T struct {\n\tAaaa  int\n\tInner struct {\n\t\tX int\n\t}\n}\n",
      (h) => h.addStructField("T", "B", "int"),
      "package a\n\ntype T struct {\n\tAaaa  int\n\tInner struct {\n\t\tX int\n\t}\n\tB int\n}\n"
    );
  });

  it("aligns with an embedded field that carries a tag or a comment, and not with a bare one", async () => {
    await expectFile(
      "package a\n\ntype T struct {\n\tA        int\n\tBase     `x`\n\tBbbbbbbb string\n}\n",
      (h) => h.addStructField("T", "C", "int"),
      "package a\n\ntype T struct {\n\tA        int\n\tBase     `x`\n\tBbbbbbbb string\n\tC        int\n}\n"
    );
    await expectFile(
      "package a\n\ntype T struct {\n\tA int\n\tBase\n}\n",
      (h) => h.addStructField("T", "Longer", "int"),
      "package a\n\ntype T struct {\n\tA int\n\tBase\n\tLonger int\n}\n"
    );
  });

  it("writes a one-line struct over several lines, with its fields", async () => {
    await expectFile("package a\n\ntype User struct{ A int }\n", (h) => h.addStructField("User", "Bcd", "string"), "package a\n\ntype User struct {\n\tA   int\n\tBcd string\n}\n");
  });

  it("targets a grouped, generic or empty struct and indents by the declaration", async () => {
    await expectFile(
      "package a\n\ntype (\n\tUser struct {\n\t\tID int\n\t}\n\tRole int\n)\n",
      (h) => h.addStructField("User", "Name", "string"),
      "package a\n\ntype (\n\tUser struct {\n\t\tID   int\n\t\tName string\n\t}\n\tRole int\n)\n"
    );
    await expectFile(
      "package a\n\ntype (\n\tTeam struct{}\n)\n",
      (h) => h.addStructField("Team", "ID", "int"),
      "package a\n\ntype (\n\tTeam struct {\n\t\tID int\n\t}\n)\n"
    );
    await expectFile(
      "package a\n\ntype Box[T any] struct {\n\tValue T\n}\n",
      (h) => h.addStructField("Box", "Next", "*Box[T]"),
      "package a\n\ntype Box[T any] struct {\n\tValue T\n\tNext  *Box[T]\n}\n"
    );
    await expectFile("package a\n\ntype C struct {\n}\n", (h) => h.addStructField("C", "A", "int"), "package a\n\ntype C struct {\n\tA int\n}\n");
  });

  it("changes nothing for a field with the same type and tag, ignoring whitespace", async () => {
    const source = 'package a\n\ntype User struct {\n\tID int `json:"id"`\n}\n';
    await expectFile(source, (h) => h.addStructField("User", "ID", "int", { tag: 'json:"id"' }), source);
    await expectFile('package a\n\ntype U struct {\n\tM map[string]int\n}\n', (h) => h.addStructField("U", "M", "map[ string ]int"), 'package a\n\ntype U struct {\n\tM map[string]int\n}\n');
  });

  it.each([
    ["no such struct", "package a\n\ntype Account struct{}\n"],
    ["a type that is not a struct", "package a\n\ntype User int\n"],
    ["a struct inside a function", "package a\n\nfunc f() {\n\ttype User struct{}\n}\n"],
    ["a field with another type", "package a\n\ntype User struct {\n\tID string\n}\n"],
    ["a field with another tag", 'package a\n\ntype User struct {\n\tID int `json:"id"`\n}\n'],
    ["an embedded field of that name", "package a\n\ntype User struct {\n\t*pkg.ID\n}\n"],
  ])("rejects %s", async (_, source) => {
    await expectReject(source, (h) => h.addStructField("User", "ID", "int"), "addStructField");
  });

  it("keeps CRLF and the byte order mark", async () => {
    await expectFile("﻿package a\r\n\r\ntype T struct {\r\n\tA int\r\n}\r\n", (h) => h.addStructField("T", "Bcd", "int"), "﻿package a\r\n\r\ntype T struct {\r\n\tA   int\r\n\tBcd int\r\n}\r\n");
  });
});

describe("addFunction (A-210)", () => {
  it("appends after one blank line and keeps the final newline state", async () => {
    await expectFile("package a\n\nfunc A() {}", (h) => h.addFunction("func B() error { return nil }"), "package a\n\nfunc A() {}\n\nfunc B() error { return nil }");
    await expectFile("package a\n\nfunc A() {}\n", (h) => h.addFunction("func B() {}"), "package a\n\nfunc A() {}\n\nfunc B() {}\n");
    await expectFile("package a\r\n", (h) => h.addFunction("func B() {\n\treturn\n}"), "package a\r\n\r\nfunc B() {\r\n\treturn\r\n}\r\n");
  });

  it("accepts a doc comment with the function", async () => {
    await expectFile("package a\n", (h) => h.addFunction("// B does.\nfunc B() {}"), "package a\n\n// B does.\nfunc B() {}\n");
  });

  it("changes nothing for the same function ignoring whitespace, and rejects another text", async () => {
    await expectFile("package a\n\nfunc B() error { return nil }\n", (h) => h.addFunction("func B()  error { return nil }"), "package a\n\nfunc B() error { return nil }\n");
    await expectReject("package a\n\nfunc B() {}\n", (h) => h.addFunction("func B() { run() }"), "addFunction");
  });

  it("appends an init that differs from every init and skips an identical one", async () => {
    await expectFile("package a\n\nfunc init() { a() }\n", (h) => h.addFunction("func init() { b() }"), "package a\n\nfunc init() { a() }\n\nfunc init() { b() }\n");
    await expectFile("package a\n\nfunc init() { a() }\n", (h) => h.addFunction("func init() { a() }"), "package a\n\nfunc init() { a() }\n");
  });

  it("appends a blank function that differs, like init", async () => {
    await expectFile("package a\n\nfunc _() { a() }\n", (h) => h.addFunction("func _() { b() }"), "package a\n\nfunc _() { a() }\n\nfunc _() { b() }\n");
  });

  it("treats a method of the same name as another declaration, not a clash", async () => {
    await expectFile("package a\n\nfunc (s S) B() {}\n", (h) => h.addFunction("func B() {}"), "package a\n\nfunc (s S) B() {}\n\nfunc B() {}\n");
  });
});

describe("addMethod (A-211)", () => {
  const store = "package store\n\ntype Store struct {\n\tdb *sql.DB\n}\n\nfunc New(db *sql.DB) *Store {\n\treturn &Store{db: db}\n}\n";

  it("goes after the type, then after the type's last method", async () => {
    await expectFile(
      store,
      (h) => h.addMethod("Store", "func (s *Store) Close() error {\n\treturn s.db.Close()\n}").addMethod("Store", "func (s *Store) Ping() error {\n\treturn s.db.Ping()\n}"),
      "package store\n\ntype Store struct {\n\tdb *sql.DB\n}\n\nfunc (s *Store) Close() error {\n\treturn s.db.Close()\n}\n\nfunc (s *Store) Ping() error {\n\treturn s.db.Ping()\n}\n\nfunc New(db *sql.DB) *Store {\n\treturn &Store{db: db}\n}\n"
    );
  });

  it("goes after the last method of that type even when other code follows it", async () => {
    await expectFile(
      "package a\n\ntype S struct{}\n\nfunc (s S) A() {}\n\nfunc other() {}\n\nfunc (s *S) B() {}\n\nfunc tail() {}\n",
      (h) => h.addMethod("S", "func (s S) C() {}"),
      "package a\n\ntype S struct{}\n\nfunc (s S) A() {}\n\nfunc other() {}\n\nfunc (s *S) B() {}\n\nfunc (s S) C() {}\n\nfunc tail() {}\n"
    );
  });

  it("goes at the end when the file does not declare the type, and after a grouped declaration", async () => {
    await expectFile("package a\n\nfunc f() {}\n", (h) => h.addMethod("S", "func (s S) Run() {}"), "package a\n\nfunc f() {}\n\nfunc (s S) Run() {}\n");
    await expectFile(
      "package a\n\ntype (\n\tS struct{}\n\tT int\n)\n\nfunc f() {}\n",
      (h) => h.addMethod("S", "func (s S) Run() {}"),
      "package a\n\ntype (\n\tS struct{}\n\tT int\n)\n\nfunc (s S) Run() {}\n\nfunc f() {}\n"
    );
  });

  it("accepts a pointer or generic receiver and a doc comment", async () => {
    await expectFile(
      "package a\n\ntype Box[T any] struct{}\n",
      (h) => h.addMethod("Box", "// Put stores.\nfunc (b *Box[T]) Put(v T) {}"),
      "package a\n\ntype Box[T any] struct{}\n\n// Put stores.\nfunc (b *Box[T]) Put(v T) {}\n"
    );
  });

  it("changes nothing for a method with the same text and rejects another text, whatever the receiver", async () => {
    const source = "package a\n\ntype S struct{}\n\nfunc (s S) Run() {}\n";
    await expectFile(source, (h) => h.addMethod("S", "func (s S)  Run() { }"), source);
    await expectReject(source, (h) => h.addMethod("S", "func (s *S) Run() {}"), "addMethod");
    await expectReject(source, (h) => h.addMethod("S", "func (s S) Run() { stop() }"), "addMethod");
  });

  it("keeps CRLF in the inserted method", async () => {
    await expectFile(
      "package a\r\n\r\ntype S struct{}\r\n",
      (h) => h.addMethod("S", "func (s S) Run() {\n\treturn\n}"),
      "package a\r\n\r\ntype S struct{}\r\n\r\nfunc (s S) Run() {\r\n\treturn\r\n}\r\n"
    );
  });
});

describe("the queries still work next to the ops", () => {
  it("reads an import an op just added", async () => {
    let imports: unknown;
    await apply("package a\n", async (h) => {
      await h.addImport("fmt", { name: "f" });
      imports = await h.getImports();
    });
    expect(imports).toEqual([{ path: "fmt", name: "f", line: 3, column: 8 }]);
  });
});

describe("a file without a final newline", () => {
  it("keeps it that way when a field goes into the last declaration", async () => {
    await expectFile(
      "package a\n\ntype T struct {\n\tA int\n}",
      (h) => h.addStructField("T", "B", "int"),
      "package a\n\ntype T struct {\n\tA int\n\tB int\n}"
    );
  });
});

describe("an op on an empty file", () => {
  it.each([
    ["addImport", (h: any) => h.addImport("fmt")],
    ["addStructField", (h: any) => h.addStructField("T", "A", "int")],
    ["addFunction", (h: any) => h.addFunction("func f() {}")],
    ["addMethod", (h: any) => h.addMethod("T", "func (t T) M() {}")],
  ])("%s rejects, naming the op, and leaves the file as it is", async (op, chain) => {
    await expectReject("", chain, op);
    await expectReject("\ufeff", chain, op);
  });

  it("still checks the arguments first", async () => {
    await expectReject("", (h: any) => h.addImport(""), "`path`");
  });
});

describe("addType (A-246)", () => {
  it.each([
    ["a struct after one blank line", "package a\n\ntype User struct {\n\tID int\n}\n", "type Role struct {\n\tName string\n}", "package a\n\ntype User struct {\n\tID int\n}\n\ntype Role struct {\n\tName string\n}\n"],
    ["a defined type after a function", "package a\n\nfunc A() {}", "type ID int", "package a\n\nfunc A() {}\n\ntype ID int"],
    ["an alias", "package a\n\ntype ID int\n", "type Alias = ID", "package a\n\ntype ID int\n\ntype Alias = ID\n"],
    ["an interface on one line", "package a\n", "type Store interface{ Close() error }", "package a\n\ntype Store interface{ Close() error }\n"],
    ["a generic type", "package a\n", "type Set[T comparable] map[T]struct{}", "package a\n\ntype Set[T comparable] map[T]struct{}\n"],
    ["a type with its doc comment", "package a\n", "// ID names a user.\ntype ID int", "package a\n\n// ID names a user.\ntype ID int\n"],
    ["a type in a CRLF file", "package a\r\n", "type T struct {\n\tA int\n}", "package a\r\n\r\ntype T struct {\r\n\tA int\r\n}\r\n"],
  ])("appends %s", async (_, before, source, after) => {
    await expectFile(before, (h) => h.addType(source), after);
  });

  it.each([
    ["the same text with other whitespace", "package a\n\ntype ID int\n", "type  ID  int"],
    ["the same type inside a group", "package a\n\ntype (\nID int\n)\n", "type ID int"],
  ])("leaves the file as it is for %s", async (_, before, source) => {
    await expectFile(before, (h) => h.addType(source), before);
  });

  it.each([
    ["a group of one type", "type (\n\tA int\n)"],
    ["two types", "type A int\ntype B int"],
    ["a function", "func C() {}"],
    ["a variable", "var x = 1"],
    ["an unfinished struct", "type T struct {"],
    ["a type missing a comma in a multi-line literal", "type T struct {\n\tA int `a:\"b\"`\n\tB func(\n\t\ta int\n\t)\n}"],
    ["an empty source", ""],
  ])("rejects %s, naming the source, and leaves the file as it is", async (_, source) => {
    await expectReject("package a\n\ntype ID int\n", (h) => h.addType(source), "`source` must be exactly one type declaration");
  });

  it("rejects a source that is not a string", async () => {
    await expectReject("package a\n", (h: any) => h.addType(1), "`source` must be a string");
  });

  it.each([
    ["a type", "package a\n\ntype ID int\n"],
    ["a type in a group", "package a\n\ntype (\nID int\n)\n"],
    ["an alias", "package a\n\ntype ID = int\n"],
  ])("rejects another text for the name of %s", async (_, before) => {
    await expectReject(before, (h) => h.addType("type ID string"), "addType");
  });

  it("does not compare a function, a variable or a constant of the same name", async () => {
    await expectFile("package a\n\nfunc ID() {}\n", (h) => h.addType("type ID int"), "package a\n\nfunc ID() {}\n\ntype ID int\n");
  });

  it("checks the source before the empty file", async () => {
    await expectReject("", (h) => h.addType("func C() {}"), "`source`");
  });
});

describe("addStatement (A-250)", () => {
  const run = "package a\n\nfunc (s *S) Run() error {\n\tprepare()\n\t// done\n\treturn nil\n}\n";

  it("writes at the start, before the final return with its comment, and at the end", async () => {
    await expectFile(run, (h) => h.addStatement("S.Run", "defer s.cleanup()", { position: "start" }), run.replace("\tprepare()", "\tdefer s.cleanup()\n\tprepare()"));
    await expectFile(run, (h) => h.addStatement("S.Run", "s.log()", { position: "beforeReturn" }), run.replace("\t// done", "\ts.log()\n\t// done"));
    await expectFile(run, (h) => h.addStatement("S.Run", "wait()"), run.replace("\t// done\n\treturn nil\n", "\t// done\n\treturn nil\n\twait()\n"));
  });

  it("lays several lines out as gofmt does and opens an empty body", async () => {
    await expectFile("package a\n\nfunc A() {}\n", (h) => h.addStatement("A", "if ok {\nrun()\n}"), "package a\n\nfunc A() {\n\tif ok {\n\t\trun()\n\t}\n}\n");
    await expectFile(
      "package a\n\nfunc A() {\n}\n",
      (h) => h.addStatement("A", "  switch x {\ncase 1:\nrun(\na,\nb,\n)\ndefault:\nstop()\n}"),
      "package a\n\nfunc A() {\n\tswitch x {\n\tcase 1:\n\t\trun(\n\t\t\ta,\n\t\t\tb,\n\t\t)\n\tdefault:\n\t\tstop()\n\t}\n}\n"
    );
  });

  it("indents once for brackets opened on the same line, as gofmt does", async () => {
    await expectFile(
      "package a\n\nfunc A() {}\n",
      (h) => h.addStatement("A", 'mux.HandleFunc("/x", func(w http.ResponseWriter, r *http.Request) {\nw.WriteHeader(200)\n})\nenc.Encode(map[string]string{\n"a": "b",\n})'),
      'package a\n\nfunc A() {\n\tmux.HandleFunc("/x", func(w http.ResponseWriter, r *http.Request) {\n\t\tw.WriteHeader(200)\n\t})\n\tenc.Encode(map[string]string{\n\t\t"a": "b",\n\t})\n}\n'
    );
    await expectFile("package a\n\nfunc A() {}\n", (h) => h.addStatement("A", "call(a, func() {\nrun()\n}, b)"), "package a\n\nfunc A() {\n\tcall(a, func() {\n\t\trun()\n\t}, b)\n}\n");
  });

  it("keeps the lines inside a raw string as written", async () => {
    await expectFile("package a\n\nfunc A() {}\n", (h) => h.addStatement("A", "x := `a\n  b`"), "package a\n\nfunc A() {\n\tx := `a\n  b`\n}\n");
  });

  it("opens a body written on one line, keeping its statements", async () => {
    await expectFile("package a\n\nfunc A() { a(); b() }\n", (h) => h.addStatement("A", "c()", { position: "start" }), "package a\n\nfunc A() {\n\tc()\n\ta()\n\tb()\n}\n");
  });

  it("uses the file's line ending", async () => {
    await expectFile("package a\r\n\r\nfunc A() {\r\n\ta()\r\n}\r\n", (h) => h.addStatement("A", "if x {\ny()\n}"), "package a\r\n\r\nfunc A() {\r\n\ta()\r\n\tif x {\r\n\t\ty()\r\n\t}\r\n}\r\n");
  });

  it.each([
    ["package a\n\nfunc A() { a(); b() }\n", "A", "a()", { position: "start" }],
    ["package a\n\nfunc A() { a(); b() }\n", "A", "b()", { position: "end" }],
    ["package a\n\nfunc A() { a(); b() }\n", "A", "a()\nb()", { position: "start" }],
    ["package a\n\nfunc A() int { a(); return 1 }\n", "A", "a()", { position: "beforeReturn" }],
    ["package a\n\nfunc (s S[T]) A() { a() }\n", "S.A", " a( ) ", {}],
  ])("leaves the file as it is when the statements already sit at the position (%#)", async (before, name, source, options) => {
    await expectFile(before, (h: any) => h.addStatement(name, source, options), before);
  });

  it("writes statements that sit at another place", async () => {
    await expectFile("package a\n\nfunc A() {\n\ta()\n\tb()\n}\n", (h) => h.addStatement("A", "a()", { position: "end" }), "package a\n\nfunc A() {\n\ta()\n\tb()\n\ta()\n}\n");
  });

  it.each([
    ["a function declaration", "A", "func B() {}", {}, "source"],
    ["an unfinished call", "A", "a(", {}, "source"],
    ["an empty source", "A", "", {}, "source"],
    ["a comment only", "A", "// note", {}, "source"],
    ["a closing brace that ends the body", "A", "a()\n}\nfunc B() {\nb()", {}, "source"],
    ["a source that is not a string", "A", 1, {}, "source"],
    ["an unknown position", "A", "a()", { position: "middle" }, "options"],
    ["an unknown option", "A", "a()", { at: "start" }, "options"],
    ["three parts", "A.B.C", "a()", {}, "funcOrMethod"],
    ["a keyword", "func", "a()", {}, "funcOrMethod"],
    ["a name that is not a string", 1, "a()", {}, "funcOrMethod"],
  ])("rejects %s, naming the argument", async (_, name, source, options, rejected) => {
    await expectReject("package a\n\nfunc A() {\n\ta()\n}\n", (h: any) => h.addStatement(name, source, options), `\`${rejected}\``);
  });

  it.each([
    ["a missing function", "package a\n\nfunc A() {}\n", "B", {}],
    ["a method named as a function", "package a\n\nfunc (s S) B() {}\n", "B", {}],
    ["a function named as a method", "package a\n\nfunc B() {}\n", "S.B", {}],
    ["several init functions", "package a\n\nfunc init() {}\n\nfunc init() {}\n", "init", {}],
    ["no return", "package a\n\nfunc A() { b() }\n", "A", { position: "beforeReturn" }],
    ["an empty body for beforeReturn", "package a\n\nfunc A() {}\n", "A", { position: "beforeReturn" }],
    ["a return that is not final", "package a\n\nfunc A() int { if x { return 1 }; b(); c() }\n", "A", { position: "beforeReturn" }],
    ["a function without a body", "package a\n\nfunc A()\n", "A", {}],
    ["an empty file", "", "A", {}],
  ])("rejects %s with an error naming the op", async (_, before, name, options) => {
    await expectReject(before, (h: any) => h.addStatement(name, "a()", options), "addStatement");
  });
});
