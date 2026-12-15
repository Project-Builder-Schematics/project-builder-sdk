# Reading Go with queries

A query is an op that resolves to plain data about a file and leaves the file as it is. The Go
dialect (`@pbuilder/sdk/go`) ships six: `calls`, `getAssignments`, `getCompositeLiterals`, `getImports`, `getDeclarations` and `getSelectors`.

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

A query reports each Go value it finds as `{ kind, text, constant }`:

- `kind` is the one `getAssignments` gives the same text as a value (see its table), read from the
  syntax alone. It does not change `constant` or `value`: `prefix + "/v1"`
  has `kind` `string` and `constant` true with no `value`, and the name of a `const` has `kind`
  `identifier` and the `value` of that `const`. A spread argument such as `xs...` has `kind` `other`
  and keeps its `...` in `text`.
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
// -> [{ callee: "Route", kind: "function", name: "Route", line: 4, column: 2, args: [{ kind: "string", text: 'prefix + "/users"', constant: true }] },
//     { callee: "Route", kind: "function", name: "Route", line: 5, column: 2, args: [{ kind: "string", text: "`/raw`", constant: true, value: "/raw" }] },
//     { callee: "Route", kind: "function", name: "Route", line: 6, column: 2, args: [{ kind: "number", text: "0x1F", constant: true, value: 31 }] },
//     { callee: "Route", kind: "function", name: "Route", line: 7, column: 2, args: [{ kind: "identifier", text: "r.URL.Path", constant: false }] }]
```

## `calls(callee?)`

Every call whose function, as written, is `callee`, such as `md5.New`, `db.Query` or `New[int]`.
With no argument it returns every call. The dialect also returns every conversion written like a
call, such as `[]byte(s)`.

Returns `[{ callee, kind, name, receiver?, qualified?, line, column, args }]`. `args` holds a read
value for each argument, in order, and a spread argument keeps its `...` in its text. `line` and
`column` place the start of the call. A call written inside another call is an entry of its own.
`callee` is the text as written.

- `name` is the last identifier of the callee, without type arguments: `New` for `New[int]`, and
  `Query` for `s.db.Query`. The dialect has no types, so it cannot tell `fns[0](x)` from a generic
  call and reads its name as `fns`. A conversion's `name` is the whole callee, such as `[]byte` or
  `(*T)`, and so is the name of a callee that is not an identifier, such as `f()` in `f()(x)`.
- `kind` follows the syntax of the callee. It is `function` for a bare callee and for `pkg.Member`
  when an import of the file binds `pkg`; `method` for any other callee written with a `.`; and
  `conversion` when the callee is a type literal such as `[]byte`, `map[string]int`, `struct{}` or
  `(*T)`. A conversion to a named type, such as `UserID(x)`, reads like a call of a function, and
  the dialect has no types to say otherwise.
- `receiver` is the text before the last `.`, such as `db` or `s.db`. Only a method has one. A
  package the file does not import reads as a value, so `fmt.Println` without an `fmt` import is a
  method of `fmt`.
- `qualified` resolves the callee through the imports of the file to `importpath.Member`, so
  `osexec.Command` with `osexec "os/exec"` is `os/exec.Command`. An import binds its alias, or the
  last element of its path without a final `/vN`, and a `gopkg.in` path binds its last element
  without the `.vN` suffix, so `gopkg.in/yaml.v3` binds `yaml`; a `_` import binds nothing. A bare callee
  resolves only when the file has exactly one `.` import, does not declare the name at the top level
  and the name is not predeclared in Go, as functions such as `len` and types such as `string` are.
  The field is absent for a method on a value, for a call of a function the file declares, for
  `len`, `new`, `panic` and the other predeclared functions, for a conversion such as `string(b)`,
  and for a package the file does not import.

An absent field is left out of the entry, never `null`. To get one name for every call, read
`call.qualified ?? call.callee`.

```go
import osexec "os/exec"

func main() {
	osexec.Command("ls")
	db.Query(q)
	run(args...)
}
```

```ts
await go.find("main.go").calls();
// -> [{ callee: "osexec.Command", kind: "function", name: "Command", qualified: "os/exec.Command",
//       line: 4, column: 2, args: [{ text: '"ls"', constant: true, value: "ls" }] },
//     { callee: "db.Query", kind: "method", name: "Query", receiver: "db",
//       line: 5, column: 2, args: [{ text: "q", constant: false }] },
//     { callee: "run", kind: "function", name: "run",
//       line: 6, column: 2, args: [{ text: "args...", constant: false }] }]
```

Limits: the dialect reads names, not scopes, so a local variable named like an import still counts
as that import. With several `.` imports it cannot tell which one declares a bare name, so it sets
no `qualified`.

### A name argument carries its value

An argument written as a single name has `resolved` when the function that holds the call settles
what the name holds there (A-253 to A-255). `resolved` is `{ text, constant, value?, kind, line, column }`:
the read value and the kind of the right side of the last plain assignment to the name before the
call, and the `line` and `column` of the name that assignment writes. The field is left out when the
function does not settle the name, never `null`.

```go
func find(db *sql.DB, id string, admin bool) {
	q := "SELECT * FROM users WHERE id = " + id
	db.Query(q)
	t := "users"
	if admin {
		t = "admins"
	}
	db.Query(t)
}
```

```ts
await go.find("main.go").calls("db.Query");
// -> [{ callee: "db.Query", kind: "method", name: "Query", receiver: "db", line: 5, column: 2,
//       args: [{ kind: "identifier", text: "q", constant: false,
//                resolved: { kind: "concatenation", text: '"SELECT * FROM users WHERE id = " + id',
//                            constant: false, line: 4, column: 2 } }] },
//     { callee: "db.Query", kind: "method", name: "Query", receiver: "db", line: 10, column: 2,
//       args: [{ kind: "identifier", text: "t", constant: false }] }]
```

- The assignment is a statement of the function's own body: a `:=`, an `=`, a `var` with a value or
  a local `const`. A statement with several names pairs them as `getAssignments` does, so
  `stmt, args := build(id)` gives each name the whole call `build(id)`.
- The scope is the innermost function, method or function literal. A name declared outside a
  function literal has no `resolved` inside it, and a package-level variable never has one. A
  parameter has one only after the body assigns it with a plain `=`.
- An assignment inside an `if`, `for`, `switch`, `select` or a bare block never settles a name, and
  a `:=` there declares another variable, so a call after the block reads the outer one.
- Nothing resolves when another write can reach the call: an assignment in a branch, a compound
  assignment, `++` or `--`, a `range` target, a function literal that assigns the name, a `&` that
  takes it, a label between the assignment and the call, or a loop that holds the call and writes
  the name.
- The trace takes one step. `y := x` gives `resolved` the name `x` with kind `identifier` and does
  not follow it.

### `reaching`: every value a name argument can hold

When `resolved` is left out because a branch, a `case` or a block also assigns the name, the
argument can carry `reaching` instead (A-267, with the contract of A-266). It is a list with one
element of the shape of `resolved` for each plain assignment to the name in the function that runs
before the call, in source order:

```go
func find(db *sql.DB, admin bool) {
	t := "users"
	if admin {
		t = "admins"
	}
	db.Query(t)
}
```

```ts
await go.find("main.go").calls("db.Query");
// -> [{ callee: "db.Query", kind: "method", name: "Query", receiver: "db", line: 8, column: 2,
//       args: [{ kind: "identifier", text: "t", constant: false,
//                reaching: [
//                  { kind: "string", text: '"users"', constant: true, value: "users", line: 4, column: 2 },
//                  { kind: "string", text: '"admins"', constant: true, value: "admins", line: 6, column: 3 } ] }] }]
```

An evaluator can drop a finding only when every element is safe. The list can hold a value that a
later assignment always replaces, so it never misses a value the name can have. Two assignments of
the same value give two elements, and `resolved` and `reaching` are never both present.

`reaching` is present only when all of these hold, and is otherwise left out, never as a partial
list:

- every write of the variable in the function, before or after the call, is a `:=`, an `=` or a
  `var` with a value. A `+=`, `++` or `--`, a `range` or receive target, a `&` that takes the name
  and a write inside a function literal each leave it out. A `var` with no value writes nothing;
- the function's own body assigns the name before the call, so a name that only branches assign
  has none, even when every arm of an `if` assigns it;
- no loop that holds the call writes the name, and no label comes before the call;
- the name is not a parameter, a receiver or a named result, and is declared in the function.

A `:=` in a branch declares another variable and is not a write of the argument's. An assignment
whose right side holds the call, as in `r = db.Query(r)`, gives the call no element.

### Conversions come back too

The dialect has no types, so it cannot always tell a conversion from a call. A validator that lists
the calls of a file also gets conversions such as `[]byte(s)` or `string(b)`, with the type as the
callee. `kind` is `conversion` when the callee is a type literal, but `string(b)` and `UserID(x)`
name a type like a function, so they are `function`. `Map[int, string](x)` is reported the same way, with `Map[int, string]` as its callee.

A validator that looks for forbidden functions drops the entries with `kind: "conversion"`, and
can also drop the entries that name a type. A callee that is a type literal starts with `[`, `map[`, `*`, `chan`, `func(`, `struct` or `interface`,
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
  filter above does not drop it. Its `kind` is `conversion`.
- The `callee` argument is matched by the text as written, so `md5.New` does not match a call
  through an import alias. Read `qualified` to compare calls by the package they resolve to.
- The query does not report type arguments, since the grammar cannot tell `F[T](x)` from an index
  expression.

## `getAssignments()`

Every value the file binds to a name, a field or a key.

Returns `[{ kind, target, name, value, line, column }]`, in the order a walk of the file meets
them. A function literal or a composite literal inside another value gives its own entries after
the entry that holds it. `line` and `column` place the start of the target.

- `kind` is `variable` or `constant` for a `var` or `const` spec, alone or in a group. For a `:=` or
  `=` statement it is `field` when the target is a selector such as `cfg.Password`, `key` when it is
  an index written with a string literal such as `m["token"]`, and `variable` for any other target.
  For a keyed element of a composite literal it is `field` when the key is an identifier, as in
  `Config{Password: "x"}`, and `key` for any other key, as in `map[string]string{"password": "x"}`.
  The dialect has no types, so the form of the key decides, not whether the literal is a struct or
  a map.
- `target` is the source text of what receives the value. `name` is its last identifier: the field
  of a selector, the decoded string of a string key, the base of an index or a dereference.
- `value` is `{ kind, text, string? }`. `text` is the source text of the value, and `string` holds
  the decoded constant when `kind` is `string`.

`value.kind` follows the syntax of the value, never what a library does:

| `value.kind` | Value |
| --- | --- |
| `string` | An interpreted or raw string literal, or a `+` of constant strings, which the dialect folds |
| `number` | An integer, floating-point, imaginary or rune literal |
| `boolean`, `null` | `true` and `false`; `nil` |
| `call` | A call or a conversion, so `fmt.Sprintf("%s", x)` is `call` |
| `concatenation` | A `+` with at least one operand that is not constant |
| `identifier` | A name, qualified or not, such as `q` or `cfg.Password` |
| `other` | Anything else: a composite literal, a function literal, a `+` of constants that are not all strings |

Go has no interpolation syntax, so a value is never `interpolated`. A value between parentheses has
the kind of what it holds and keeps the parentheses in its `text`.

A statement with several targets gives one entry for each. With one value for each name, the
entries take the values in pairs, as in `a, b := 1, "x"`. With a single value for several names, as
in `a, b := f()`, each entry takes that value. These forms give no entry: a spec without a value,
such as `var x int` or a `const` that repeats the previous value after `iota`; a compound assignment
such as `x += "a"` and an increment; the clause of a `for` with `range`; and a target `_`.

```go
const retries = 3

func main() {
	cfg.Password = "x"
	c := Config{Debug: true}
	a, b := 1, "y"
}
```

```ts
await go.find("main.go").getAssignments();
// -> [{ kind: "constant", target: "retries", name: "retries", line: 1, column: 7,
//       value: { kind: "number", text: "3" } },
//     { kind: "field", target: "cfg.Password", name: "Password", line: 4, column: 2,
//       value: { kind: "string", text: '"x"', string: "x" } },
//     { kind: "variable", target: "c", name: "c", line: 5, column: 2,
//       value: { kind: "other", text: "Config{Debug: true}" } },
//     { kind: "field", target: "Debug", name: "Debug", line: 5, column: 14,
//       value: { kind: "boolean", text: "true" } },
//     { kind: "variable", target: "a", name: "a", line: 6, column: 2, value: { kind: "number", text: "1" } },
//     { kind: "variable", target: "b", name: "b", line: 6, column: 5,
//       value: { kind: "string", text: '"y"', string: "y" } }]
```

Limits: the query reads one file and never follows a value to where it came from, so an identifier
value stays `identifier`.

## `getCompositeLiterals()`

Every composite literal of the file, such as `http.Client{}`, `Config{Debug: true}`,
`map[string]int{"a": 1}` or `[]string{"x"}`. It takes no argument. Use it when a check needs the
literal itself: `getAssignments` only has an entry for a field the literal sets, so it cannot tell
an `http.Client{}` without a `Timeout` from no `http.Client` at all.

Returns `[{ type, qualified, fields, positional, line, column }]`, one entry for each literal, in
the order each literal starts, so a literal comes before the ones inside it. A literal inside a
field value, a function literal or another literal has its own entry, and it also stays the value
of the field that holds it. `line` and `column` place the start of the type, or the `{` of a literal
whose type is not written.

- `type` is the type as written, without the `&` of `&T{}`: `&http.Client{}` has `type`
  `http.Client`.
- `qualified` resolves the type through the imports as `calls` resolves a callee, so `http.Client`
  is `net/http.Client`. A type the file declares, and a type literal such as `[]T`, have none.
- A literal whose type is elided, as in `[]T{{A: 1}}` or `map[string]*T{"a": {A: 1}}`, has the
  element or key type of the literal around it, `T` in both, when that literal is written as a
  slice, array or map type. When the type around it is a name, such as `Users` declared as `[]T`,
  the dialect has no types to look it up, so `type` and `qualified` are absent.
- `fields` has one entry for each keyed element, `{ kind, name, value, line, column }`. `kind` and
  `name` follow `getAssignments`: `field` for an identifier key and `key` for any other, with `name`
  the identifier, the decoded string of a string key, or the source text of any other key. `value`
  is a [read value](#read-values) with its `kind`, and `line` and `column` place the key.
- `positional` is the number of elements written without a key, `0` when every element has one.

```go
import (
	"net/http"
	"time"
)

func main() {
	a := &http.Client{}
	b := &http.Client{Timeout: 5 * time.Second}
}
```

```ts
await go.find("main.go").getCompositeLiterals();
// -> [{ type: "http.Client", qualified: "net/http.Client", fields: [], positional: 0, line: 7, column: 8 },
//     { type: "http.Client", qualified: "net/http.Client", positional: 0, line: 8, column: 8, fields: [
//       { kind: "field", name: "Timeout", line: 8, column: 20, value: { kind: "other", text: "5 * time.Second", constant: false } } ] }]
```

Limits: the query never resolves a named type, so a literal of a type declared as `[]T` gives no
type to its elided elements.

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

Every struct, interface, function, method, defined type and alias declared at the top level of the
file, a type of a grouped `type ( ... )` declaration included, and every type declared inside a
function or a method.

Every entry has `kind`, `name`, `line` and `column`, where `line` and `column` place the name.
`kind` is `struct`, `interface`, `func`, `method`, `type` or `alias`.

- A defined type such as `type ID int` has `kind` `type`, and an alias such as `type A = B` has
  `kind` `alias`. Both have `type`, the text of the type on the right of the declaration, such as
  `int`, `func(int) error` or `[]T`. A type parameter list is not part of `name` or `type`.
- A type declared inside a function or a method has `local: true` and `function`, the name of the
  enclosing function or `Type.Name` for a method, as `addStatement` takes it. It comes right after the
  entry of that function. A type declared in a function literal that no function declaration holds
  has `local` and no `function`. A struct or an interface declared there keeps its `kind` and its
  `fields`, `methods` and `embeds`. No other entry has `local`.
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

Limits: the query never resolves a type, so `type` is always the text as written, and an alias is
not followed to what it names. It reads the
struct tag as one string and does not split it into keys.

## `getSelectors(selector?)`

Returns each selector expression, written `operand.name`, that is not what a call calls (A-256).
`calls` lists only calls, so a package member read as a value, such as `http.DefaultClient` or
`tls.VersionTLS10`, can only be found here. With a selector, only the entries written exactly that
way come back (A-258).

```go
import (
	"crypto/tls"
	stdhttp "net/http"
)

func client() *stdhttp.Client {
	cfg := &tls.Config{MinVersion: tls.VersionTLS10}
	c := stdhttp.DefaultClient
	stdhttp.DefaultClient.Do(r)
	return c
}
```

```ts
await go.find("client.go").getSelectors();
// -> [{ text: "tls.VersionTLS10", operand: "tls", name: "VersionTLS10", qualified: "crypto/tls.VersionTLS10", line: 9, column: 33 },
//     { text: "stdhttp.DefaultClient", operand: "stdhttp", name: "DefaultClient", qualified: "net/http.DefaultClient", line: 10, column: 7 },
//     { text: "stdhttp.DefaultClient", operand: "stdhttp", name: "DefaultClient", qualified: "net/http.DefaultClient", line: 11, column: 2 }]
```

- `qualified` is the import path, a dot and `name` when an import of the file binds the operand,
  by the same binding as a callee's `qualified` (A-257). Compare it, not `text`, to find a member
  however the file spelled the import.
- A field read such as `cfg.MinVersion` and a method value such as `c.Do` are included, with no
  `qualified`. A selector inside a longer one, such as `s.db` in `s.db.Name`, has its own entry,
  after the longer one.
- A type such as `stdhttp.Client` in a declaration or a composite literal is not an expression and
  has no entry, and neither has the key of a keyed field. The operand of a call, such as
  `stdhttp.DefaultClient` in `stdhttp.DefaultClient.Do(r)`, has one; the callee itself does not.
- Without types, `pkg.New[int]()` and `pkg.Fns[0]()` read alike, so both are callees and give no
  entry, as `calls` reports them.
