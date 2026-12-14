# Reading Go with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The Go
dialect (`@pbuilder/sdk/go`) ships three: `calls`, `getImports` and `getDeclarations`.

Use a query when an evaluator has to look at how code is used: which calls a file makes and with
what arguments, which packages it imports, which structs carry which tags, which functions and
methods it declares. A query never edits the file and never emits a directive. For the general
mechanism, see [queries in the dialect guide](./authoring-a-dialect.md#queries-ops-that-return-a-value).
The shapes follow [the TypeScript queries](./typescript-queries.md#what-every-query-returns).

```ts
import * as go from "@pbuilder/sdk/go";

const hashes = await go.find("internal/hash/hash.go").calls("md5.New");
```

## What every query returns

- Plain data that serializes to JSON, never an AST node. For a node, use `.inspect()` with `withTree`.
- Every entry that points into the file carries `line` and `column`, counted from 1. A tab counts
  as one column.
- Entries come in the order a walk of the file meets them, so an enclosing call comes before the
  calls inside it.
- `[]` when nothing matches. A query never fails because what it looks for is absent.

### Read values

A query reports each Go value it finds as `{ text, constant }`:

- `text` is the source text as written.
- `constant` says whether the value resolves, inside its file, to literals that no request can
  influence.
- `value` is present when the value resolves to a string, an integer or a floating-point literal,
  and holds that literal: the decoded string, or the number.

An identifier resolves to the value that a `const` declaration of the same file gives that name,
at the top level or inside a function. In `const a, b = 1, "two"`, `a` resolves to `1` and `b` to
`"two"`. A `const` spec that gives no value, as after `iota`, resolves to nothing. Any other value
resolves to itself.

A value is constant when it resolves to a string, integer, floating-point, imaginary or rune
literal; to a `+` whose two sides are constant; or to a constant between parentheses. A call, a
parameter or a field is never constant, and neither is a value that leads back to itself or one
that starts with a unary operator such as `-1`. A `+` of two constants is constant but carries no
`value`: the dialect does not evaluate it.

Strings and numbers decode the way Go reads them:

- An interpreted string has its escapes decoded: `\a \b \f \n \r \t \v \\ \' \"`, `\xHH`, `\ooo`,
  `\uHHHH` and `\UHHHHHHHH`.
- A raw string holds its content with carriage returns removed.
- An integer is read in any base (`0x`, `0o`, `0b`, a leading `0` for octal) with `_` separators.
- A floating-point literal is read in decimal or hexadecimal form.
- A rune or an imaginary literal is constant and has no `value`.

```go
const prefix = "/api"

func Register() {
	Route(prefix + "/users")
	Route(`/raw`)
	Route(0x1F)
	Route(r.URL.Path)
}
```

```ts
await go.find("routes.go").calls("Route");
// -> [{ callee: "Route", line: 4, column: 2, args: [{ text: 'prefix + "/users"', constant: true }] },
//     { callee: "Route", line: 5, column: 2, args: [{ text: "`/raw`", constant: true, value: "/raw" }] },
//     { callee: "Route", line: 6, column: 2, args: [{ text: "0x1F", constant: true, value: 31 }] },
//     { callee: "Route", line: 7, column: 2, args: [{ text: "r.URL.Path", constant: false }] }]
```

## `calls(callee?)`

Every call whose function, as written, is `callee`, such as `md5.New`, `db.Query` or `New[int]`.
With no argument it returns every call. The dialect also returns every conversion written like a
call, such as `[]byte(s)`.

Returns `[{ callee, line, column, args }]`. `args` holds a read value for each argument, in
order, and a spread argument keeps its `...` in its text. `line` and `column` place the start of
the call. A call written inside another call is an entry of its own.

```go
func main() {
	h := md5.New()
	run(args...)
}
```

```ts
await go.find("main.go").calls();
// -> [{ callee: "md5.New", line: 2, column: 7, args: [] },
//     { callee: "run", line: 3, column: 2, args: [{ text: "args...", constant: false }] }]
```

### Conversions come back too

The dialect has no types, so it cannot tell a conversion from a call. A validator that lists the
calls of a file also gets conversions such as `[]byte(s)` or `string(b)`, with the type as the
callee. `Map[int, string](x)` is reported the same way, with `Map[int, string]` as its callee.

A validator that looks for forbidden functions can drop the entries that name a type. A callee
that is a type literal starts with `[`, `map[`, `*`, `chan`, `func(`, `struct` or `interface`,
and a callee can be one of Go's predeclared type names:

```ts
const TYPE_LITERAL = /^(\[|map\[|\*|chan|func\(|struct|interface)/;
const PREDECLARED_TYPES = new Set([
  "bool", "byte", "complex64", "complex128", "error", "float32", "float64", "int", "int8", "int16",
  "int32", "int64", "rune", "string", "uint", "uint8", "uint16", "uint32", "uint64", "uintptr", "any",
]);

const found = await go.find("main.go").calls();
const realCalls = found.filter((call) => !TYPE_LITERAL.test(call.callee) && !PREDECLARED_TYPES.has(call.callee));
```

With `b := []byte(s)`, `n := int(x)` and `h := md5.New()` in the file, `found` holds all three and
`realCalls` holds `md5.New` only.

Limits:

- A conversion to a named type of the codebase, such as `UserID(x)`, looks exactly like a call and
  cannot be filtered without types.
- A type written in parentheses, such as `(*T)(x)`, keeps its parentheses in the callee, so the
  filter above does not drop it.
- The callee is matched by its text, so `md5.New` does not match a call through an import alias.
- The query does not report type arguments, since the grammar cannot tell `F[T](x)` from an index
  expression.

## `getImports()`

Every import of the file, from every import declaration with or without parentheses.

Returns `[{ path, line, column }]`, plus `name` when the import gives one: an alias, `_` or `.`.
`path` is the imported path without its quotes, and `line` and `column` place the start of the
import.

```go
import "fmt"

import (
	"os"
	str "strings"
	_ "embed"
)
```

```ts
await go.find("main.go").getImports();
// -> [{ path: "fmt", line: 1, column: 8 },
//     { path: "os", line: 4, column: 2 },
//     { path: "strings", name: "str", line: 5, column: 2 },
//     { path: "embed", name: "_", line: 6, column: 2 }]
```

Limits: the query reads declarations only. It never checks that a package exists or that an import
is used.

## `getDeclarations()`

Every struct, interface, function and method declared at the top level of the file, a type of a
grouped `type ( ... )` declaration included. Other types, such as `type ID int` or an alias, are
not reported, and neither is a declaration inside a function body.

Every entry has `kind`, `name`, `line` and `column`, where `line` and `column` place the name.
`kind` is `struct`, `interface`, `func` or `method`.

- A struct has `fields`, each `{ name, type, embedded, line, column }` plus `tag` when the field has
  one, holding the tag's text without its quotes. A field written `a, b int` gives an entry for
  each name. An embedded field takes the name Go gives it, its type name without `*`, package or
  type arguments, and has `embedded: true`; its `type` is written as in the file, and its `line`
  and `column` place the start of the field.
- An interface has `methods`, each `{ name, parameters, results, line, column }`, and `embeds`, the
  text of each embedded interface or type constraint.
- A function has `parameters` and `results`. A method has them too, plus `receiver`, which is
  `{ type, pointer }` plus `name` when the receiver is named. `type` is the receiver's type name
  without `*` and type parameters.
- A parameter or a result is `{ type }` plus `name` when it is named, and `a, b int` gives an
  entry for each name. A variadic parameter keeps its `...` in its type.

```go
type User struct {
	ID int `json:"id"`
	*Base
}

func (s *store) Get(ctx context.Context, id int) (*User, error) {
	return nil, nil
}
```

```ts
await go.find("store.go").getDeclarations();
// -> [{ kind: "struct", name: "User", line: 1, column: 6, fields: [
//       { name: "ID", type: "int", tag: 'json:"id"', embedded: false, line: 2, column: 2 },
//       { name: "Base", type: "*Base", embedded: true, line: 3, column: 2 } ] },
//     { kind: "method", name: "Get", line: 6, column: 17,
//       receiver: { name: "s", type: "store", pointer: true },
//       parameters: [{ name: "ctx", type: "context.Context" }, { name: "id", type: "int" }],
//       results: [{ type: "*User" }, { type: "error" }] }]
```

Limits: the query never resolves a type, so `type` is always the text as written. It reads the
struct tag as one string and does not split it into keys.
