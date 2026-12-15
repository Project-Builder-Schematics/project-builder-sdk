# The Go dialect

`@pbuilder/sdk/go` reads and edits `.go` files. Its queries serve evaluation schematics that check
a Go codebase: which calls a file makes and with what arguments, which values it assigns to which
names, fields and keys, which packages it imports, which structs, interfaces, functions and methods
it declares. Its ops serve generators: they add an import, a struct field, a function, a method or a
type, and write them the way gofmt does.

```ts
import * as go from "@pbuilder/sdk/go";

// internal/hash/hash.go:
// package hash
//
// import "crypto/md5"
//
// func Sum(b []byte) []byte {
// 	h := md5.New()
// 	h.Write(b)
// 	return h.Sum(nil)
// }
export const run = async () => {
  const uses = await go.find("internal/hash/hash.go").calls("md5.New");
  // -> [{ callee: "md5.New", line: 6, column: 7, args: [] }]
};
```

An op example, for a generator:

```ts
// internal/domain/user.go:
// package domain
//
// type User struct {
// 	ID   int    `json:"id"`
// 	Name string `json:"name"`
// }
export const run = async () => {
  await go
    .find("internal/domain/user.go")
    .addImport("time")
    .addStructField("User", "CreatedAt", "time.Time", { tag: 'json:"created_at"' })
    .addMethod("User", "func (u User) Label() string { return u.Name }");
};
// -> package domain
// ->
// -> import "time"
// ->
// -> type User struct {
// -> 	ID        int       `json:"id"`
// -> 	Name      string    `json:"name"`
// -> 	CreatedAt time.Time `json:"created_at"`
// -> }
// ->
// -> func (u User) Label() string { return u.Name }
```

## Files

`find` accepts a path whose file name ends in `.go` and has a stem before it. Every other path,
`go.mod` and `go.sum` included, throws synchronously with the `dialect operation failed: ` prefix,
before any query runs. A file that is not valid Go syntax fails the factory with
`could not parse "<path>"` and is left as it is, and so does a non-empty file without a package
clause. A compile error that is not a syntax error, such as an unknown type or an unused import,
does not: the dialect sees only its file and has no compiler behind it. An empty file is valid
and has nothing to query or edit.

The grammar accepts some programs Go rejects, so the parse check adds three rules of Go's own: a
semicolon is inserted after a line that ends in an identifier, a literal, `break`, `continue`,
`fallthrough`, `return`, `++`, `--`, `)`, `]` or `}`; a file has one package clause, first, with
every import declaration before the other declarations; and `go` and `defer` take a call that is
not parenthesized. A brace on the line after `func f()`, a multi-line list without its trailing
comma, an import after a function and `defer 1` therefore fail the factory. The samples the test
suite checks record what `gofmt -e` says about each one, and `isValidGo` gives the same verdict on
all of them but two. Both are forms that parse but can never compile, which the dialect rejects and
gofmt accepts: a function type used as a value, `_ = func()`, and `.(type)` outside a type switch,
`x := y.(type)`. A file whose last line has no final newline is read as Go reads it, with a
semicolon at the end of the file.

The parser is [tree-sitter-go](https://github.com/tree-sitter/tree-sitter-go) 0.25.0, compiled to
WebAssembly and run by `web-tree-sitter`, so the SDK ships no native binary. That grammar predates
two forms recent Go accepts: a method with type parameters, such as
`func (r *Rand) N[Int intType](n Int) Int`, and `new` given a value, such as `new(42)`. A file that
uses either fails the factory, even though `go build` accepts it.

## Queries

Six queries read a file and leave it as it is: `calls(callee?)` the calls and the conversions
written like calls, `getAssignments()` the values bound to names, fields and keys,
`getCompositeLiterals()` the composite literals, `getImports()` the imports, `getDeclarations()`
the structs, interfaces, functions, methods, defined types and aliases, including the types declared
inside functions, and `getSelectors(selector?)` the selector expressions that are not calls, such as
`http.DefaultClient`. See [reading Go with queries](./go-queries.md)
for the shapes and their limits.

## Ops

Six ops edit a file. Each leaves the file as it is when the code is already there, and each
rejects before it touches the file when an argument is invalid, the target does not exist, or the
file is empty, since an empty file has no package clause to write after.

### Arguments

These checks run before any other, so an invalid value rejects even where the op would leave the
file as it is. The error names the op and the argument.

- A name (`typeName`, a field `name`, the `name` of an import) is a Go identifier: a letter or `_`
  followed by letters, digits and `_`, where a letter is any Unicode letter. It is not one of the 25
  keywords of Go and not `_` alone. An import name may also be `_` or `.`.
- An import path is not empty and holds no space, no control character and none of
  ``!"#$%&'()*,:;<=>?[\]^`{|}``.
- A type parses as exactly one Go type.
- A tag holds no backquote and no line break, and is written between backquotes.
- The code of a function or a method is written as given and trusted as factory code, but it must
  parse as exactly one declaration of that kind. A comment above it is allowed.
- The code of a type must parse as exactly one type declaration of one type. A comment above it is
  allowed.
- `funcOrMethod` is `Name` or `Type.Name`, each a Go identifier. `position` is `start`, `end` or
  `beforeReturn`. The statements of `addStatement` must parse as one or more statements.

### `addImport(path, { name? })`

Imports `path`, under `name` when it is given: an alias, `_` or `.`.

- An import of that path under that name, or without a name when none is given, changes nothing.
- A path the file imports under another name rejects, and so does an alias the file gives to
  another path. `_` and `.` never clash with another path, since Go allows several blank and dot
  imports.
- The import goes into the first parenthesized declaration, in the first group (a run of imports
  between blank lines) that holds an import of its kind: a standard library path, whose first
  element has no dot, or any other path. Within the group it goes before the first import whose
  path sorts after it, then by name, as gofmt sorts them. A comment on the lines above an import
  stays with that import.
- When no group holds its kind, a standard library import starts a new group before the first one
  and any other import starts a new group after the last one.
- With no parenthesized declaration, the first declaration other than `import "C"` becomes one and
  holds both imports. With only `import "C"`, or none, the op writes `import "path"` after the last
  import declaration, or after the package clause, with a blank line on each side. `import "C"` is
  never edited, because cgo reads the comment written just before it.

```ts
// before:
// package main
//
// import (
// 	"fmt"
// 	"os"
// )
await go.find("main.go").addImport("github.com/acme/db", { name: "store" });
// after:
// package main
//
// import (
// 	"fmt"
// 	"os"
//
// 	store "github.com/acme/db"
// )
```

### `addStructField(typeName, name, type, { tag? })`

Writes `name type` after the last field of the struct, with `tag` between backquotes. `typeName`
names a struct type declared at the top level, alone or in a grouped `type ( ... )` declaration,
generic or not. A name that matches no such struct, a type that is not a struct, or a struct
declared inside a function rejects.

- A struct written on one line, such as `struct{}` or `struct{ A int }`, is written over several
  lines.
- A field of that name with the same type and tag, compared ignoring whitespace, changes nothing.
  A field of that name with another type or another tag rejects, and so does an embedded field of
  that name.
- A one-line struct that holds a comment rejects: edit it with `.modify()`.

The new field is aligned as gofmt aligns it. Names, types, tags and trailing comments line up in
columns, so the op also rewrites the other fields of the section it joins. A section is a run of
consecutive fields written on one line each. A blank line, a comment line or a field written over
several lines ends it, and so does an embedded field with no tag and no comment. The last cell of a
line is never padded, so a type is padded only among the lines that have a tag or a comment after
it. Fields outside the section keep their bytes.

```ts
// before:
// type User struct {
// 	ID   int    `json:"id"`
// 	Name string `json:"name"`
// }
await go.find("user.go").addStructField("User", "CreatedAt", "time.Time", { tag: 'json:"created_at"' });
// after:
// type User struct {
// 	ID        int       `json:"id"`
// 	Name      string    `json:"name"`
// 	CreatedAt time.Time `json:"created_at"`
// }
```

### `addFunction(source)`

Appends `source` at the end of the file after one blank line. `source` parses as exactly one
function declaration without a receiver.

- A function of the same name with the same text, ignoring whitespace, changes nothing.
- A function of the same name with another text rejects, because Go forbids two functions of one
  name.
- `init` (and `_`) may be declared more than once, so an `init` whose text differs from every
  `init` of the file is appended.

```ts
await go.find("util.go").addFunction("func Double(n int) int { return n * 2 }");
// util.go now ends with: a blank line, then func Double(n int) int { return n * 2 }
```

### `addMethod(typeName, source)`

Writes `source`, exactly one method declaration whose receiver type is `typeName`, with or without
`*` and type parameters. A `source` with no receiver, or with another receiver type, rejects as an
invalid argument.

- The method goes after the last method of that type in the file.
- With no method, it goes after the declaration of the type, below the line where that declaration
  ends.
- With no declaration of the type in the file, it goes at the end, since Go lets the methods of a
  type live in any file of its package.
- A blank line separates it from the code around it.
- A method of that type and name with the same text, ignoring whitespace, changes nothing. One with
  another text rejects, whatever its receiver is, pointer or value.

```ts
await go.find("store.go").addMethod("Store", "func (s *Store) Close() error { return s.db.Close() }");
// before: type Store struct{ ... } then func New() ...
// after:  type Store struct{ ... } then the Close method, then func New() ...
```

### `addType(source)`

Appends `source` at the end of the file after one blank line. `source` parses as exactly one type
declaration of one type: a struct, an interface, a defined type such as `type ID int`, or an alias
such as `type A = B`, generic or not. A grouped `type ( ... )` declaration rejects, even with one
type, and so does any other declaration or code that is not valid Go syntax.

- A type of the same name with the same text, ignoring whitespace, changes nothing. The type may be
  declared alone or inside a group in the file.
- A type of the same name with another text rejects, because Go forbids two types of one name.
- Only type names are compared. A function, a variable or a constant of that name is not checked,
  since the dialect has no compiler.

```ts
await go.find("role.go").addType("type Role struct {\n\tName string\n}");
// role.go now ends with: a blank line, then type Role struct { Name string }
```

### `addStatement(funcOrMethod, source, { position? })`

Writes `source`, one or more statements, in the body of one function or method.

- `funcOrMethod` is `Name` for a function and `Type.Name` for a method of `Type`, with a pointer or
  a value receiver and with or without type parameters. `Name` never names a method and `Type.Name`
  never names a function.
- `position` is `start` (the first line of the body), `end` (the last line before the closing brace)
  or `beforeReturn` (the line before the `return` that ends the body). It is `end` when omitted. A
  return inside an `if` or a loop does not count, and neither does a return followed by another
  statement. A comment on the lines directly above that return, or above the statement the source
  goes before, stays with it.
- `source` must parse as statements: a `var`, `const` or `type` declaration is one, a function
  declaration is not, and a source with only comments rejects. It is written with tabs at the depth
  of the body in gofmt's layout, whatever indentation you gave it, and a body written on one line,
  such as `{}`, opens into lines.
- When the statements of `source`, ignoring whitespace, already sit in that order at the position,
  the file stays as it is. The same statements at another place do not count.
- It rejects when the file does not declare the function or method, when the name is ambiguous
  (only `init` can repeat), and when `position` is `beforeReturn` and the body does not end in a
  return. It never falls back to `end`.

```ts
await go.find("store.go").addStatement("Store.Close", "defer s.mu.Unlock()", { position: "start" });
// func (s *Store) Close() error {
//     defer s.mu.Unlock()
//     ... the rest of the body
```

## Format

Inserted lines are indented with tabs and take the file's line ending, and a UTF-8 byte order mark
and the final newline are kept. A new top-level declaration is separated from the code around it by
one blank line. Apart from the realignment of a struct section, an op changes only the bytes it
must.

When the file is formatted as gofmt prints it, and the code you pass is too, the file after the op
is formatted as gofmt prints it. The guarantee has a limit: when gofmt would change the file, the
op keeps every difference it did not write, and the fields of the section it realigns are rewritten
as gofmt would write them. The dialect never runs gofmt and never reads its settings.

## The escape hatch: `.modify(fn)`

`.modify(fn)` hands `fn` the live `GoDocument`, whose `text` you may replace.
`withTree(text, fn)` parses `text` with the dialect's parser, runs `fn` over the root node and
frees the tree when `fn` returns or throws. Have `fn` return plain data such as offsets or
strings, since a node is unusable once the tree is freed. `isValidGo(text)` is true when `text`
parses with no syntax error and has a package clause.

```ts
await go.find("main.go").modify((doc) => {
  const [start, end] = go.withTree(doc.text, (root) => {
    const name = root.descendantsOfType("identifier").find((node) => node.text === "old")!;
    return [name.startIndex, name.endIndex];
  });
  doc.text = doc.text.slice(0, start) + "renamed" + doc.text.slice(end);
});
```

`.inspect(fn)` reads the document without editing it, and `withTree` queries it the same way:

```ts
const specs = await go.find("main.go").inspect((doc) =>
  go.withTree(doc.text, (root) => root.descendantsOfType("import_spec").map((node) => node!.text))
);
```

For what `withTree` does not cover, such as reparsing an edited tree, build a parser from
`astLibrary` (`web-tree-sitter`) and the exported `language`, and free each tree with `delete()`.
